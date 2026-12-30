use super::{to_error_string, track_uuid};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::LazyLock,
    time::UNIX_EPOCH,
};

static CUE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[([0-9]{1,4}):([0-5][0-9])(?:[.:]([0-9]{1,3}))?\]").unwrap());
static OFFSET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\[offset:\s*([+-]?[0-9]+)\]").unwrap());
static WORD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<[0-9]+:[0-5][0-9](?:\.[0-9]+)?>").unwrap());
static HEADER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*\[(?:ar|al|ti|by|au|length|offset|re|ve):[^\]]*\]\s*$").unwrap()
});

// Keep cue times for the player, but keep metadata and timing out of search
// documents and sentiment scores. Embedded lyrics remain the primary text.
pub(super) fn searchable_text(text: &str) -> Option<String> {
    let lines = text
        .trim_start_matches('\u{feff}')
        .lines()
        .filter(|line| !HEADER.is_match(line))
        .map(|line| {
            WORD.replace_all(&CUE.replace_all(line, ""), "")
                .trim()
                .to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n");
    let text = lines.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

// Match the browser's lyricCues handling for the TV WebSocket snapshot.
pub(crate) fn timed_cues(text: &str) -> Vec<(f64, String)> {
    let offset = OFFSET
        .captures(text)
        .and_then(|parts| parts[1].parse::<i64>().ok())
        .unwrap_or(0) as f64
        / 1000.0;
    let mut cues = Vec::new();
    // Bound expansion when a single long line carries many timestamps.
    let mut remaining = 4 * 1024 * 1024usize;
    for line in text.trim_start_matches('\u{feff}').lines() {
        if !CUE.is_match(line) {
            continue;
        }
        let line_text = CUE.replace_all(line, "");
        let body = WORD.replace_all(&line_text, "");
        for stamp in CUE.captures_iter(line) {
            let Some(left) = remaining.checked_sub(body.len() + 64) else {
                return Vec::new();
            };
            remaining = left;
            let minutes = stamp[1].parse::<u32>().unwrap();
            let seconds = stamp[2].parse::<u32>().unwrap();
            let fraction = stamp.get(3).map_or(0.0, |digits| {
                digits.as_str().parse::<f64>().unwrap() / 10_f64.powi(digits.len() as i32)
            });
            cues.push((
                (f64::from(minutes * 60 + seconds) + fraction - offset).max(0.0),
                body.trim().to_owned(),
            ));
        }
    }
    cues.sort_by(|a, b| a.0.total_cmp(&b.0));
    cues
}

pub(super) fn display_text(embedded: Option<String>, path: &Path) -> Option<String> {
    if let Some(text) = crate::discovery::read_sidecar(path) {
        if CUE.is_match(&text) || embedded.is_none() {
            return Some(text);
        }
    }
    embedded
}

// Watch sidecars independently so an LRC edit cannot invalidate audio profiles.
pub(super) type Versions = BTreeMap<String, (u64, u64)>;

pub(super) fn versions(root: &Path, audio: &[PathBuf]) -> Result<Versions, String> {
    let mut entries = Versions::new();
    for path in audio {
        for ext in ["lrc", "LRC"] {
            let file = path.with_extension(ext);
            let Ok(meta) = fs::symlink_metadata(&file) else {
                continue;
            };
            if !meta.is_file() || meta.len() > 1024 * 1024 {
                continue;
            }
            let modified = meta
                .modified()
                .ok()
                .and_then(|m| m.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos() as u64);
            entries.insert(track_uuid(root, &file)?, (modified, meta.len()));
        }
    }
    Ok(entries)
}

pub(super) fn store_versions(connection: &Connection, versions: &Versions) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO library_settings (key, value) VALUES ('lrc_versions', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            [serde_json::to_string(versions).map_err(to_error_string)?],
        )
        .map_err(to_error_string)?;
    Ok(())
}

pub(super) fn indexed_versions(connection: &Connection) -> Result<Versions, String> {
    let data: Option<String> = connection
        .query_row(
            "SELECT value FROM library_settings WHERE key = 'lrc_versions'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(to_error_string)?;
    serde_json::from_str(data.as_deref().unwrap_or("{}")).map_err(to_error_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tv_cues_apply_offset_repeat_and_sort() {
        let text = "[offset:250]\n[00:05.5][00:01.25]a<00:02>\n[00:00.125]b";
        assert_eq!(
            timed_cues(text),
            vec![(0.0, "b".into()), (1.0, "a".into()), (5.25, "a".into())]
        );
        assert!(timed_cues("plain").is_empty());
    }

    #[test]
    fn sidecar_search_excludes_cues_and_preserves_line_breaks() {
        let lrc = "\u{feff}[ti:Example]\r\n[offset:-20]\n[00:01.00][01:02]alpha<00:02.1>\n[00:05]\n[00:06.500]beta";
        assert_eq!(searchable_text(lrc).as_deref(), Some("alpha\n\nbeta"));
        assert_eq!(searchable_text("[ar:Example]\n[00:01.0]"), None);
        assert_eq!(searchable_text("one\n[two]").as_deref(), Some("one\n[two]"));
    }

    #[test]
    fn sidecar_changes_are_detected_even_when_audio_is_unchanged() {
        let root = super::super::tests::unique_temp_dir();
        fs::create_dir_all(&root).unwrap();
        let files = vec![root.join("a.mp3")];
        let file = root.join("a.LRC");
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE library_settings(key TEXT PRIMARY KEY, value TEXT);")
            .unwrap();
        assert_eq!(
            indexed_versions(&db).unwrap(),
            versions(&root, &files).unwrap()
        );
        fs::write(&file, "[00:01]alpha").unwrap();
        let initial = versions(&root, &files).unwrap();
        assert!(!initial.is_empty());
        store_versions(&db, &initial).unwrap();
        assert_eq!(indexed_versions(&db).unwrap(), initial);
        assert_eq!(
            display_text(Some("tag".into()), &files[0]).as_deref(),
            Some("[00:01]alpha")
        );
        fs::write(&file, "plain").unwrap();
        assert_ne!(initial, versions(&root, &files).unwrap());
        assert_eq!(
            display_text(Some("tag".into()), &files[0]).as_deref(),
            Some("tag")
        );
        assert_eq!(display_text(None, &files[0]).as_deref(), Some("plain"));
        fs::remove_file(file).unwrap();
        assert!(versions(&root, &files).unwrap().is_empty());
        assert_eq!(display_text(None, &files[0]), None);
        fs::remove_dir_all(root).unwrap();
    }
}
