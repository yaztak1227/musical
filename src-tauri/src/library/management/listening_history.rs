use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use tauri::{async_runtime::spawn_blocking, AppHandle, Emitter};

use super::super::{
    app_database_path, open_database, open_database_for_read, required_app_database_path,
    to_error_string, unix_timestamp_millis,
};

const HISTORY_ENABLED_KEY: &str = "listening_history_enabled";
const HISTORY_CHANGED_EVENT: &str = "musical-listening-history-changed";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlaybackStat {
    play_count: i64,
    last_played_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryEntry {
    track_id: String,
    played_at: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistorySnapshot {
    enabled: bool,
    stats: HashMap<String, PlaybackStat>,
}

impl Default for HistorySnapshot {
    fn default() -> Self {
        Self {
            enabled: true,
            stats: HashMap::new(),
        }
    }
}

fn has_table(connection: &Connection, table: &str) -> Result<bool, String> {
    connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",
            [table],
            |row| row.get(0),
        )
        .map_err(to_error_string)
}

fn is_enabled(connection: &Connection) -> Result<bool, String> {
    let setting: Option<String> = connection
        .query_row(
            "SELECT value FROM library_settings WHERE key=?1",
            [HISTORY_ENABLED_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(to_error_string)?;
    Ok(setting.as_deref() != Some("false"))
}

fn prepare_history(connection: &Connection) -> Result<(), String> {
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS playback_stats (
            track_uuid TEXT PRIMARY KEY,
            play_count INTEGER NOT NULL CHECK(play_count >= 0),
            last_played_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS playback_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            track_uuid TEXT NOT NULL,
            played_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS playback_history_date_idx ON playback_history(played_at DESC);",
        )
        .map_err(to_error_string)
}

pub(super) fn load_history(connection: &Connection) -> Result<HistorySnapshot, String> {
    let enabled = is_enabled(connection)?;
    if !has_table(connection, "playback_stats")? {
        return Ok(HistorySnapshot {
            enabled,
            ..Default::default()
        });
    }
    let mut query = connection
        .prepare(
            "SELECT s.track_uuid,s.play_count,s.last_played_at FROM playback_stats s
         INNER JOIN tracks t ON t.uuid=s.track_uuid",
        )
        .map_err(to_error_string)?;
    let stats = query
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                PlaybackStat {
                    play_count: row.get(1)?,
                    last_played_at: row.get(2)?,
                },
            ))
        })
        .map_err(to_error_string)?
        .collect::<Result<HashMap<_, _>, _>>()
        .map_err(to_error_string)?;
    Ok(HistorySnapshot { enabled, stats })
}

fn record(connection: &mut Connection, track_id: &str, played_at: i64) -> Result<bool, String> {
    let transaction = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(to_error_string)?;
    if !is_enabled(&transaction)? {
        return Ok(false);
    }
    let known = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM tracks WHERE uuid=?1)",
            [track_id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(to_error_string)?;
    if !known {
        return Ok(false);
    }
    prepare_history(&transaction)?;
    transaction.execute(
        "INSERT INTO playback_stats(track_uuid,play_count,last_played_at) VALUES(?1,1,?2)
         ON CONFLICT(track_uuid) DO UPDATE SET play_count=play_count+1,last_played_at=excluded.last_played_at",
        params![track_id,played_at],
    ).map_err(to_error_string)?;
    transaction
        .execute(
            "INSERT INTO playback_history(track_uuid,played_at) VALUES(?1,?2)",
            params![track_id, played_at],
        )
        .map_err(to_error_string)?;
    transaction.commit().map_err(to_error_string)?;
    Ok(true)
}

fn set_enabled(connection: &Connection, enabled: bool) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO library_settings(key,value) VALUES(?1,?2)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![HISTORY_ENABLED_KEY, if enabled { "true" } else { "false" }],
        )
        .map_err(to_error_string)?;
    Ok(())
}

fn clear(connection: &mut Connection) -> Result<(), String> {
    let transaction = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(to_error_string)?;
    prepare_history(&transaction)?;
    transaction
        .execute("DELETE FROM playback_history", [])
        .map_err(to_error_string)?;
    transaction
        .execute("DELETE FROM playback_stats", [])
        .map_err(to_error_string)?;
    transaction.commit().map_err(to_error_string)
}

fn history_on_day(
    connection: &Connection,
    start: i64,
    end: i64,
) -> Result<Vec<HistoryEntry>, String> {
    if end <= start || end - start > 90_000_000 {
        return Err("libraryExtra.invalidHistoryDate".into());
    }
    if !has_table(connection, "playback_history")? {
        return Ok(Vec::new());
    }
    let mut query = connection
        .prepare(
            "SELECT h.track_uuid,h.played_at FROM playback_history h
         INNER JOIN tracks t ON t.uuid=h.track_uuid
         WHERE h.played_at>=?1 AND h.played_at<?2 ORDER BY h.played_at DESC, h.id DESC",
        )
        .map_err(to_error_string)?;
    let rows = query
        .query_map(params![start, end], |row| {
            Ok(HistoryEntry {
                track_id: row.get(0)?,
                played_at: row.get(1)?,
            })
        })
        .map_err(to_error_string)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(to_error_string)
}

#[tauri::command]
pub(crate) async fn library_history_record(app: AppHandle, track_id: String) -> Result<(), String> {
    let event_app = app.clone();
    let recorded = spawn_blocking(move || {
        let mut connection = open_database(&required_app_database_path(&app)?)?;
        record(&mut connection, &track_id, unix_timestamp_millis()?)
    })
    .await
    .map_err(to_error_string)??;
    if recorded {
        let _ = event_app.emit(HISTORY_CHANGED_EVENT, ());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn library_history_set_enabled(
    app: AppHandle,
    enabled: bool,
) -> Result<(), String> {
    let event_app = app.clone();
    spawn_blocking(move || {
        let connection = open_database(&required_app_database_path(&app)?)?;
        set_enabled(&connection, enabled)
    })
    .await
    .map_err(to_error_string)??;
    let _ = event_app.emit(HISTORY_CHANGED_EVENT, ());
    Ok(())
}

#[tauri::command]
pub(crate) async fn library_history_clear(app: AppHandle) -> Result<(), String> {
    let event_app = app.clone();
    spawn_blocking(move || {
        let mut connection = open_database(&required_app_database_path(&app)?)?;
        clear(&mut connection)
    })
    .await
    .map_err(to_error_string)??;
    let _ = event_app.emit(HISTORY_CHANGED_EVENT, ());
    Ok(())
}

#[tauri::command]
pub(crate) async fn library_history_on_day(
    app: AppHandle,
    start: i64,
    end: i64,
) -> Result<Vec<HistoryEntry>, String> {
    spawn_blocking(move || {
        let Some(path) = app_database_path(&app)? else {
            return Ok(Vec::new());
        };
        history_on_day(&open_database_for_read(&path)?, start, end)
    })
    .await
    .map_err(to_error_string)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE library_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE tracks(uuid TEXT PRIMARY KEY);
            INSERT INTO tracks(uuid) VALUES('a'),('b');",
            )
            .unwrap();
        connection
    }

    #[test]
    fn records_counts_dates_and_day_events() {
        let mut connection = fixture();
        assert!(record(&mut connection, "a", 1_000).unwrap());
        assert!(record(&mut connection, "a", 2_000).unwrap());
        assert!(record(&mut connection, "b", 3_000).unwrap());
        assert!(!record(&mut connection, "missing", 4_000).unwrap());
        let snapshot = load_history(&connection).unwrap();
        assert_eq!(
            snapshot.stats["a"],
            PlaybackStat {
                play_count: 2,
                last_played_at: 2_000
            }
        );
        assert_eq!(history_on_day(&connection, 1_500, 3_500).unwrap().len(), 2);
    }

    #[test]
    fn disabling_and_clearing_are_independent() {
        let mut connection = fixture();
        record(&mut connection, "a", 1_000).unwrap();
        set_enabled(&connection, false).unwrap();
        assert!(!record(&mut connection, "a", 2_000).unwrap());
        assert_eq!(load_history(&connection).unwrap().stats["a"].play_count, 1);
        clear(&mut connection).unwrap();
        assert!(load_history(&connection).unwrap().stats.is_empty());
        assert!(!load_history(&connection).unwrap().enabled);
    }
}
