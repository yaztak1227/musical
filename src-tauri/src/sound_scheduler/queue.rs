use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
    sync::Arc,
};

const DAY: i64 = 86_400_000;
const PAUSED_KEY: &str = "sound_analysis_paused";

pub(super) fn pause_setting(db: &Path, change: Option<bool>) -> rusqlite::Result<bool> {
    let flags = if change.is_some() {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let connection = Connection::open_with_flags(db, flags)?;
    if let Some(paused) = change {
        connection.execute(
            "INSERT INTO library_settings (key,value) VALUES (?1,?2)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![PAUSED_KEY, paused.to_string()],
        )?;
        return Ok(paused);
    }
    Ok(setting(&connection, PAUSED_KEY)?.as_deref() == Some("true"))
}

fn setting(db: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    db.query_row(
        "SELECT value FROM library_settings WHERE key=?1",
        [key],
        |r| r.get(0),
    )
    .optional()
}

fn has_table(db: &Connection, name: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
        [name],
        |r| r.get(0),
    )
}

// Retain one allocation per missing ID. The three indexes let playback requests
// jump the queue and still give the oldest imports a turn without re-sorting.
#[derive(Default)]
pub(super) struct Queue {
    pending: HashSet<Arc<str>>,
    ranked: VecDeque<Arc<str>>,
    oldest: VecDeque<Arc<str>>,
    pub total: usize,
}

impl Queue {
    pub fn load(path: &Path, now: i64) -> rusqlite::Result<Self> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let profiles = path.with_file_name("sound_profiles.sqlite3");
        let attached = profiles.is_file();
        if attached {
            db.execute(
                "ATTACH DATABASE ?1 AS sound",
                [profiles.to_string_lossy().as_ref()],
            )?;
        }
        Self::read(&db, now, attached)
    }

    fn read(db: &Connection, now: i64, attached: bool) -> rusqlite::Result<Self> {
        let use_history = setting(db, "listening_history_enabled")?.as_deref() != Some("false")
            && has_table(db, "playback_history")?;
        let history = if use_history {
            "SELECT track_uuid, MAX(played_at) AS last_play FROM playback_history
             WHERE played_at >= ?1 GROUP BY track_uuid"
        } else {
            "SELECT NULL AS track_uuid, NULL AS last_play WHERE 0"
        };
        let catalog = if has_table(db, "track_catalog")? {
            "track_catalog"
        } else {
            "(SELECT NULL AS uuid,NULL AS added_at WHERE 0)"
        };
        let hit = if attached
            && db.query_row(
                "SELECT EXISTS(SELECT 1 FROM sound.sqlite_master WHERE name='profiles_v1')",
                [],
                |r| r.get::<_, bool>(0),
            )? {
            "NOT EXISTS(SELECT 1 FROM sound.profiles_v1 p WHERE p.id=t.uuid AND p.fingerprint=t.file_md5)"
        } else {
            "1"
        };
        // Group by distinct songs first so repeats cannot dominate an album or artist.
        let sql = format!(
            "WITH listened AS ({history}),
            albums_recent AS (
                SELECT t.album_group_key, MAX(h.last_play) AS latest, COUNT(*) AS breadth
                FROM listened h JOIN tracks t ON t.uuid=h.track_uuid
                WHERE h.last_play>=?2 GROUP BY t.album_group_key
            ), artists_recent AS (
                SELECT t.artist, COUNT(*) AS breadth
                FROM listened h JOIN tracks t ON t.uuid=h.track_uuid
                WHERE TRIM(t.artist)<>'' GROUP BY t.artist
            )
            SELECT t.uuid, c.added_at
            FROM tracks t
            LEFT JOIN listened h ON h.track_uuid=t.uuid
            LEFT JOIN albums_recent a ON a.album_group_key=t.album_group_key
            LEFT JOIN artists_recent ar ON ar.artist=t.artist
            LEFT JOIN track_user_state u ON u.track_uuid=t.uuid
            LEFT JOIN {catalog} c ON c.uuid=t.uuid
            WHERE {hit}
            ORDER BY (h.last_play>=?2) IS TRUE DESC, a.latest DESC, a.breadth DESC,
              COALESCE(ar.breadth,0) DESC, COALESCE(u.is_favorite,0) DESC,
              COALESCE(u.rating>=4,0) DESC, c.added_at DESC, t.uuid"
        );
        let mut stmt = db.prepare(&sql)?;
        let mut rows = stmt.query(params![now - 30 * DAY, now - 7 * DAY])?;
        let mut queue = Self::default();
        let mut by_age = Vec::new();
        while let Some(row) = rows.next()? {
            let id = Arc::<str>::from(row.get::<_, String>(0)?);
            by_age.push((row.get::<_, Option<i64>>(1)?, id.clone()));
            queue.ranked.push_back(id.clone());
            queue.pending.insert(id);
        }
        by_age.sort_unstable();
        queue.oldest = by_age.into_iter().map(|(_, id)| id).collect();
        queue.total =
            db.query_row("SELECT COUNT(*) FROM tracks", [], |r| r.get::<_, i64>(0))? as usize;
        Ok(queue)
    }

    pub fn len(&self) -> usize {
        self.pending.len()
    }
    pub fn contains(&self, id: &str) -> bool {
        self.pending.contains(id)
    }
    pub fn remove(&mut self, id: &str) {
        self.pending.remove(id);
    }
    pub fn next(&mut self, priority: &[String], turn: usize) -> Option<Arc<str>> {
        for id in priority {
            if let Some(item) = self.pending.take(id.as_str()) {
                return Some(item);
            }
        }
        let order = if turn % 10 == 9 {
            &mut self.oldest
        } else {
            &mut self.ranked
        };
        while let Some(id) = order.pop_front() {
            if self.pending.remove(&id) {
                return Some(id);
            }
        }
        None
    }
}
