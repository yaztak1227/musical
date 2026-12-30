use super::{
    open_database, open_database_for_read, required_app_database_path, to_error_string,
    unix_timestamp_millis, TrackUserStateUpdateResult,
};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use tauri::AppHandle;

const UPSERT_FAVORITE: &str = "INSERT INTO track_user_state (track_uuid, is_favorite, updated_at)
    SELECT uuid, ?2, ?3 FROM tracks WHERE uuid = ?1
    ON CONFLICT(track_uuid) DO UPDATE SET
        is_favorite = excluded.is_favorite,
        updated_at = excluded.updated_at
    RETURNING rating";

#[derive(Serialize)]
pub(crate) struct PartyTrack {
    id: String,
    title: String,
    artist: String,
    album: String,
}

pub(crate) fn search_party_tracks(app: &AppHandle, query: &str) -> Result<Vec<PartyTrack>, String> {
    let database_path = required_app_database_path(app)?;
    let connection = open_database_for_read(&database_path)?;
    let mut statement = connection
        .prepare(
            "SELECT tracks.uuid, tracks.title, tracks.artist, albums.title
         FROM tracks JOIN albums ON tracks.album_group_key = albums.group_key
         ORDER BY tracks.title COLLATE NOCASE, tracks.uuid",
        )
        .map_err(to_error_string)?;
    let normalized = query.to_lowercase();
    let words: Vec<_> = normalized.split_whitespace().collect();
    let mut tracks = Vec::new();
    let mut rows = statement.query([]).map_err(to_error_string)?;
    while tracks.len() < 40 {
        let Some(row) = rows.next().map_err(to_error_string)? else {
            break;
        };
        let track = PartyTrack {
            id: row.get(0).map_err(to_error_string)?,
            title: row.get(1).map_err(to_error_string)?,
            artist: row.get(2).map_err(to_error_string)?,
            album: row.get(3).map_err(to_error_string)?,
        };
        let label = format!("{} {} {}", track.title, track.artist, track.album).to_lowercase();
        if words.iter().all(|word| label.contains(word)) {
            tracks.push(track);
        }
    }
    Ok(tracks)
}

pub(crate) fn update_track_favorite(
    app: &AppHandle,
    track_id: String,
    is_favorite: bool,
) -> Result<TrackUserStateUpdateResult, String> {
    let database_path = required_app_database_path(app)?;
    let connection = open_database(&database_path)?;
    let rating = connection
        .query_row(
            UPSERT_FAVORITE,
            params![track_id, is_favorite, unix_timestamp_millis()?.to_string()],
            |row| row.get::<_, Option<i64>>(0),
        )
        .optional()
        .map_err(|error| format!("library.error.userStateWrite\t{error}"))?
        .ok_or_else(|| format!("library.error.trackNotFound\t{track_id}"))?;
    drop(connection);
    crate::search_index::schedule_refresh(app, true);
    Ok(TrackUserStateUpdateResult {
        track_id,
        is_favorite,
        rating,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn favorite_toggle_preserves_saved_rating_and_requires_a_known_track() {
        let connection = rusqlite::Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE tracks (uuid TEXT PRIMARY KEY);
             CREATE TABLE track_user_state (track_uuid TEXT PRIMARY KEY, is_favorite INTEGER, rating INTEGER, updated_at TEXT);
             INSERT INTO tracks (uuid) VALUES ('known');
             INSERT INTO track_user_state VALUES ('known', 0, 4, 'before');",
        ).unwrap();

        let rating: Option<i64> = connection
            .query_row(UPSERT_FAVORITE, params!["known", true, "after"], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(rating, Some(4));
        let favorite: bool = connection
            .query_row(
                "SELECT is_favorite FROM track_user_state WHERE track_uuid = 'known'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(favorite);
        let missing = connection
            .query_row(UPSERT_FAVORITE, params!["unknown", true, "after"], |row| {
                row.get::<_, Option<i64>>(0)
            })
            .optional()
            .unwrap();
        assert_eq!(missing, None);
    }
}
