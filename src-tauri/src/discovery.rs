use crate::{audio_analysis, library, lyrics_sentiment, search_index};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex, OnceLock},
    time::UNIX_EPOCH,
};
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub async fn mood_mix(
    app: AppHandle,
    request: search_index::LyricsMoodPlayRequest,
    current_id: Option<String>,
) -> Result<search_index::VoiceLyricsResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let reference = match (request.relative_to_current.as_ref(), current_id) {
            (None, _) => search_index::LyricsMoodReference::Prompt,
            (_, Some(id)) => search_index::LyricsMoodReference::CurrentTrack(id),
            _ => search_index::LyricsMoodReference::MissingCurrentTrack,
        };
        search_index::recommend_lyrics_by_mood(&app, request, reference)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn read_lrc(app: AppHandle, track_id: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = library::load_track_file_path(&app, &track_id)?;
        Ok(read_sidecar(Path::new(&path)))
    })
    .await
    .map_err(err)?
}

pub(crate) fn read_sidecar(path: &Path) -> Option<String> {
    ["lrc", "LRC"].iter().find_map(|extension| {
        let file = path.with_extension(extension);
        let meta = fs::symlink_metadata(&file).ok()?;
        if !meta.is_file() || meta.len() > 1024 * 1024 {
            return None;
        }
        fs::read_to_string(file)
            .ok()
            .filter(|text| !text.trim().is_empty())
    })
}

#[tauri::command]
pub async fn analyze_lyric_lines(
    app: AppHandle,
    track_id: String,
    text: String,
) -> Result<lyrics_sentiment::TrackLyricsAnalysis, String> {
    if text.len() > 1024 * 1024 {
        return Err("lyrics too long".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        lyrics_sentiment::analyze_track(&app, &track_id, &text)
    })
    .await
    .map_err(err)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SoundProfile {
    pub id: String,
    pub bpm: Option<f64>,
    pub brightness: f64,
    pub energy: f64,
    pub db: f64,
}

// Keep only a 10 ms envelope, not the full decoded track. Brightness approximates
// spectral centroid using the RMS of the first difference relative to the signal.
#[derive(Default)]
struct Envelope {
    samples: u64,
    sum: f64,
    delta: f64,
    last: f64,
    block_sum: f64,
    block_len: u32,
    levels: Vec<f64>,
}
impl Envelope {
    fn push(&mut self, rate: u32, pcm: &[f32]) {
        let block_size = (rate / 100).max(1);
        self.samples += pcm.len() as u64;
        let mut rest = pcm;
        while !rest.is_empty() {
            // Keep both accumulators in sample order across packet boundaries.
            let count = rest.len().min((block_size - self.block_len) as usize);
            let (part, tail) = rest.split_at(count);
            rest = tail;
            for &value in part {
                let x = if value.is_finite() {
                    f64::from(value)
                } else {
                    0.0
                };
                let difference = x - self.last;
                let square = x * x;
                self.delta += difference * difference;
                self.last = x;
                self.sum += square;
                self.block_sum += square;
            }
            self.block_len += count as u32;
            if self.block_len == block_size {
                self.levels
                    .push((self.block_sum / f64::from(block_size)).sqrt());
                self.block_sum = 0.;
                self.block_len = 0;
            }
        }
    }
    fn profile(self, id: String, rate: u32) -> Result<SoundProfile, String> {
        if self.samples == 0 || rate == 0 {
            return Err("empty audio".into());
        }
        let db = 10. * (self.sum / self.samples as f64).max(1e-10).log10();
        let brightness =
            ((self.delta / self.sum.max(1e-10)).sqrt() * f64::from(rate) / 24000.).clamp(0., 1.);
        // Reuse the level buffer for positive differences, then centered onsets.
        let mut onset = self.levels;
        for i in 1..onset.len() {
            onset[i - 1] = (onset[i] - onset[i - 1]).max(0.);
        }
        onset.pop();
        let onset_sum = onset.iter().sum::<f64>();
        let rms = (self.sum / self.samples as f64).sqrt();
        let motion = onset_sum / (onset.len().max(1) as f64 * rms.max(1e-8));
        let energy =
            (0.65 * ((db + 48.) / 40.).clamp(0., 1.) + 0.35 * (motion * 4.).min(1.)).clamp(0., 1.);
        Ok(SoundProfile {
            id,
            bpm: tempo(&mut onset, onset_sum),
            brightness,
            energy,
            db,
        })
    }
}

fn tempo(centered: &mut [f64], sum: f64) -> Option<f64> {
    if centered.len() < 800 {
        return None;
    }
    let mean = sum / centered.len() as f64;
    for value in centered.iter_mut() {
        *value -= mean;
    }
    let norm = centered.iter().map(|x| x * x).sum::<f64>();
    if norm < 1e-8 {
        return None;
    }
    let mut best = (0., 0);
    for lag in 30..=100 {
        let score = centered[lag..]
            .iter()
            .zip(centered.iter())
            .map(|(a, b)| a * b)
            .sum::<f64>()
            / norm;
        if score > best.0 {
            best = (score, lag)
        }
    }
    (best.0 > 0.075).then(|| (6000. / best.1 as f64).round())
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct ProfileKey {
    database: PathBuf,
    track_id: String,
    fingerprint: String,
}

struct ProfileFlight {
    // None while decoding; Some(None) when a drawing request produced no PCM.
    result: Mutex<Option<Option<Result<SoundProfile, String>>>>,
    done: Condvar,
}

fn active_profiles() -> &'static Mutex<HashMap<ProfileKey, Arc<ProfileFlight>>> {
    static FLIGHTS: OnceLock<Mutex<HashMap<ProfileKey, Arc<ProfileFlight>>>> = OnceLock::new();
    FLIGHTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn start_profile(key: &ProfileKey) -> (Arc<ProfileFlight>, bool) {
    let mut flights = active_profiles().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = flights.get(key) {
        return (Arc::clone(existing), false);
    }
    let flight = Arc::new(ProfileFlight {
        result: Mutex::new(None),
        done: Condvar::new(),
    });
    flights.insert(key.clone(), Arc::clone(&flight));
    (flight, true)
}

fn finish_profile(
    key: &ProfileKey,
    flight: &Arc<ProfileFlight>,
    result: Option<Result<SoundProfile, String>>,
) {
    *flight.result.lock().unwrap_or_else(|e| e.into_inner()) = Some(result);
    let mut flights = active_profiles().lock().unwrap_or_else(|e| e.into_inner());
    if flights
        .get(key)
        .is_some_and(|active| Arc::ptr_eq(active, flight))
    {
        flights.remove(key);
    }
    drop(flights);
    flight.done.notify_all();
}

fn wait_for_profile(flight: &ProfileFlight) -> Option<Result<SoundProfile, String>> {
    let mut result = flight.result.lock().unwrap_or_else(|e| e.into_inner());
    while result.is_none() {
        result = flight.done.wait(result).unwrap_or_else(|e| e.into_inner());
    }
    result.as_ref().expect("profile flight completed").clone()
}

struct ProfileLeader {
    key: ProfileKey,
    flight: Arc<ProfileFlight>,
    completed: bool,
}

impl ProfileLeader {
    fn new(key: ProfileKey, flight: Arc<ProfileFlight>) -> Self {
        Self {
            key,
            flight,
            completed: false,
        }
    }

    fn finish(mut self, result: Option<Result<SoundProfile, String>>) {
        finish_profile(&self.key, &self.flight, result);
        self.completed = true;
    }
}

impl Drop for ProfileLeader {
    fn drop(&mut self) {
        if !self.completed {
            // A decoder or consumer panic must not leave other callers blocked.
            finish_profile(&self.key, &self.flight, None);
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TrackSource {
    file: String,
    fingerprint: String,
    modified_ms: i64,
    size: i64,
}

fn profile_database_path(database: &Path) -> PathBuf {
    database.with_file_name("sound_profiles.sqlite3")
}

fn open_track_database(database: &Path) -> Result<Connection, String> {
    Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(err)
}

fn open_profile_database(database: &Path) -> Result<Connection, String> {
    let profiles = Connection::open(profile_database_path(database)).map_err(err)?;
    profiles
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS profiles_v1 (
                id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, bpm REAL,
                brightness REAL NOT NULL, energy REAL NOT NULL, db REAL NOT NULL)",
        )
        .map_err(err)?;
    Ok(profiles)
}

fn read_track_source(tracks: &Connection, track_id: &str) -> Result<TrackSource, String> {
    tracks
        .query_row(
            "SELECT file_path,file_md5,file_mtime,file_size FROM tracks WHERE uuid=?1",
            [track_id],
            |row| {
                Ok(TrackSource {
                    file: row.get(0)?,
                    fingerprint: row.get(1)?,
                    modified_ms: row.get(2)?,
                    size: row.get(3)?,
                })
            },
        )
        .map_err(err)
}

fn source_file_is_current(source: &TrackSource) -> bool {
    let Ok(metadata) = fs::metadata(&source.file) else {
        return false;
    };
    let Ok(modified_ms) = metadata.modified().and_then(|time| {
        time.duration_since(UNIX_EPOCH)
            .map_err(std::io::Error::other)
    }) else {
        return false;
    };
    metadata.len() as i64 == source.size && modified_ms.as_millis() as i64 == source.modified_ms
}

fn ensure_source_current(
    app: &AppHandle,
    database: &Path,
    tracks: &Connection,
    track_id: &str,
    source: &TrackSource,
) -> Result<(), String> {
    if library::current_database_path(app)?.as_deref() != Some(database)
        || read_track_source(tracks, track_id)? != *source
        || !source_file_is_current(source)
    {
        return Err("sound.analysis.staleSource".into());
    }
    Ok(())
}

fn cached_profile(
    profiles: &Connection,
    track_id: &str,
    fingerprint: &str,
) -> Result<Option<SoundProfile>, String> {
    profiles
        .query_row(
            "SELECT id,bpm,brightness,energy,db FROM profiles_v1 WHERE id=?1 AND fingerprint=?2",
            params![track_id, fingerprint],
            |row| {
                Ok(SoundProfile {
                    id: row.get(0)?,
                    bpm: row.get(1)?,
                    brightness: row.get(2)?,
                    energy: row.get(3)?,
                    db: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(err)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SoundProfileUpdate<'a> {
    library_path: String,
    profile: &'a SoundProfile,
}

struct ReadyProfile {
    source: TrackSource,
    profile: SoundProfile,
    reply: std::sync::mpsc::Sender<Result<(), String>>,
}

fn commit_profiles(profiles: &Connection, batch: &[ReadyProfile]) -> rusqlite::Result<()> {
    let transaction = profiles.unchecked_transaction()?;
    {
        let mut insert = transaction.prepare(
            "INSERT OR REPLACE INTO profiles_v1 (id,fingerprint,bpm,brightness,energy,db)
             VALUES (?1,?2,?3,?4,?5,?6)",
        )?;
        for item in batch {
            let profile = &item.profile;
            insert.execute(params![
                profile.id,
                item.source.fingerprint,
                profile.bpm,
                profile.brightness,
                profile.energy,
                profile.db,
            ])?;
        }
    }
    transaction.commit()
}

fn save_profile(
    app: &AppHandle,
    database: &Path,
    tracks: &Connection,
    profiles: &Connection,
    source: &TrackSource,
    profile: &SoundProfile,
) -> Result<(), String> {
    // Coalesce completions that accumulate behind a write. Never wait for a
    // partially decoded song or a timer to make up a batch.
    static PENDING: OnceLock<Mutex<HashMap<PathBuf, Vec<ReadyProfile>>>> = OnceLock::new();
    static WRITER: Mutex<()> = Mutex::new(());
    let pending = PENDING.get_or_init(Default::default);
    let (reply, receipt) = std::sync::mpsc::channel();
    pending
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(database.to_owned())
        .or_default()
        .push(ReadyProfile {
            source: source.clone(),
            profile: profile.clone(),
            reply,
        });
    {
        let _writer = WRITER.lock().unwrap_or_else(|e| e.into_inner());
        let batch = pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(database);
        if let Some(mut batch) = batch {
            batch.retain(|item| {
                if let Err(error) =
                    ensure_source_current(app, database, tracks, &item.profile.id, &item.source)
                {
                    let _ = item.reply.send(Err(error));
                    return false;
                }
                true
            });
            if !batch.is_empty() {
                let result = commit_profiles(profiles, &batch).map_err(err);
                for item in batch {
                    let _ = item.reply.send(result.clone());
                }
            }
        }
    }
    receipt.recv().map_err(err)??;
    // The payload is sufficient for a focused UI update; consumers also filter by library.
    if matches!(library::current_database_path(app), Ok(Some(current)) if current == database) {
        if let Some(root) = database.parent().and_then(Path::parent) {
            let _ = app.emit(
                "musical-sound-profile-updated",
                SoundProfileUpdate {
                    library_path: root.to_string_lossy().into_owned(),
                    profile,
                },
            );
        }
    }
    Ok(())
}

/// Blocking sound-profile entry point shared by manual requests and the Rust scheduler.
pub(crate) fn analyze_for_library(
    app: &AppHandle,
    db_path: &Path,
    track_id: &str,
) -> Result<SoundProfile, String> {
    let tracks = open_track_database(db_path)?;
    let source = read_track_source(&tracks, track_id)?;
    let profiles = open_profile_database(db_path)?;
    let key = ProfileKey {
        database: db_path.to_path_buf(),
        track_id: track_id.to_owned(),
        fingerprint: source.fingerprint.clone(),
    };
    loop {
        ensure_source_current(app, db_path, &tracks, track_id, &source)?;
        if let Some(cached) = cached_profile(&profiles, track_id, &source.fingerprint)? {
            return Ok(cached);
        }
        let (flight, is_leader) = start_profile(&key);
        if !is_leader {
            if let Some(result) = wait_for_profile(&flight) {
                return result;
            }
            // A drawing-cache hit had no PCM to share. Take the next flight.
            continue;
        }
        let leader = ProfileLeader::new(key.clone(), flight);
        let result = (|| {
            if let Some(cached) = cached_profile(&profiles, track_id, &source.fingerprint)? {
                return Ok(cached);
            }
            let mut envelope = Envelope::default();
            let rate = audio_analysis::stream_mono(&source.file, |rate, pcm| {
                envelope.push(rate, pcm);
            })?;
            let profile = envelope.profile(track_id.to_owned(), rate)?;
            save_profile(app, db_path, &tracks, &profiles, &source, &profile)?;
            Ok(profile)
        })();
        leader.finish(Some(result.clone()));
        return result;
    }
}

/// Piggyback a requested sound profile onto a drawing-cache miss's PCM stream.
pub(crate) fn with_pending_profile<T>(
    app: &AppHandle,
    track_id: &str,
    file_path: &str,
    analyze: impl FnOnce(&mut dyn FnMut(u32, &[f32])) -> Result<T, String>,
) -> Result<T, String> {
    let mut ignore_pcm = |_: u32, _: &[f32]| {};
    if !crate::sound_scheduler::wants_profile(app, track_id) {
        return analyze(&mut ignore_pcm);
    }
    let Ok(Some(database)) = library::current_database_path(app) else {
        return analyze(&mut ignore_pcm);
    };
    let Ok(tracks) = open_track_database(&database) else {
        return analyze(&mut ignore_pcm);
    };
    let Ok(source) = read_track_source(&tracks, track_id) else {
        return analyze(&mut ignore_pcm);
    };
    if source.file != file_path || !source_file_is_current(&source) {
        return analyze(&mut ignore_pcm);
    }
    let Ok(profiles) = open_profile_database(&database) else {
        return analyze(&mut ignore_pcm);
    };
    if matches!(
        cached_profile(&profiles, track_id, &source.fingerprint),
        Ok(Some(_))
    ) {
        return analyze(&mut ignore_pcm);
    }
    let key = ProfileKey {
        database: database.clone(),
        track_id: track_id.to_owned(),
        fingerprint: source.fingerprint.clone(),
    };
    let (flight, is_leader) = start_profile(&key);
    if !is_leader {
        return analyze(&mut ignore_pcm);
    }
    let leader = ProfileLeader::new(key, flight);
    if let Ok(Some(cached)) = cached_profile(&profiles, track_id, &source.fingerprint) {
        leader.finish(Some(Ok(cached)));
        return analyze(&mut ignore_pcm);
    }
    let mut envelope = Envelope::default();
    let mut sample_rate = 0;
    let analyzed = analyze(&mut |rate, pcm| {
        if !pcm.is_empty() {
            sample_rate = rate;
            envelope.push(rate, pcm);
        }
    });
    let profile_result = if analyzed.is_ok() && sample_rate != 0 {
        Some(
            envelope
                .profile(track_id.to_owned(), sample_rate)
                .and_then(|profile| {
                    save_profile(app, &database, &tracks, &profiles, &source, &profile)?;
                    Ok(profile)
                }),
        )
    } else {
        None
    };
    leader.finish(profile_result);
    analyzed
}

#[tauri::command]
pub async fn sound_profiles(app: AppHandle) -> Result<Vec<SoundProfile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let database =
            library::current_database_path(&app)?.ok_or("library.error.noLibraryScanned")?;
        // One indexed join avoids materializing every track ID and stale profile in Rust.
        let profiles_path = profile_database_path(&database);
        drop(open_profile_database(&database)?);
        let tracks = open_track_database(&database)?;
        tracks
            .execute(
                "ATTACH DATABASE ?1 AS sound_cache",
                [&profiles_path.to_string_lossy()],
            )
            .map_err(err)?;
        let mut statement = tracks
            .prepare(
                "SELECT p.id,p.bpm,p.brightness,p.energy,p.db
                 FROM tracks AS t JOIN sound_cache.profiles_v1 AS p
                 ON p.id=t.uuid AND p.fingerprint=t.file_md5",
            )
            .map_err(err)?;
        let rows = statement
            .query_map([], |row| {
                Ok(SoundProfile {
                    id: row.get(0)?,
                    bpm: row.get(1)?,
                    brightness: row.get(2)?,
                    energy: row.get(3)?,
                    db: row.get(4)?,
                })
            })
            .map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn analyze_sound(app: AppHandle, track_id: String) -> Result<SoundProfile, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let database =
            library::current_database_path(&app)?.ok_or("library.error.noLibraryScanned")?;
        analyze_for_library(&app, &database, &track_id)
    })
    .await
    .map_err(err)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completed_profiles_commit_together_or_roll_back() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE profiles_v1 (
            id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, bpm REAL,
            brightness REAL NOT NULL, energy REAL NOT NULL, db REAL NOT NULL);",
        )
        .unwrap();
        let mut batch: Vec<_> = ["one", "two"]
            .into_iter()
            .map(|id| ReadyProfile {
                source: TrackSource {
                    file: id.into(),
                    fingerprint: format!("fp-{id}"),
                    modified_ms: 0,
                    size: 0,
                },
                profile: SoundProfile {
                    id: id.into(),
                    bpm: None,
                    brightness: 0.5,
                    energy: 0.5,
                    db: -12.,
                },
                reply: std::sync::mpsc::channel().0,
            })
            .collect();
        commit_profiles(&db, &batch).unwrap();
        assert!(cached_profile(&db, "two", "fp-two").unwrap().is_some());
        batch[0].profile.db = -24.;
        batch[1].profile.energy = f64::NAN;
        assert!(commit_profiles(&db, &batch).is_err());
        assert_eq!(
            cached_profile(&db, "one", "fp-one").unwrap().unwrap().db,
            -12.
        );
    }

    #[test]
    fn optimized_envelope_matches_previous_calculation_bit_for_bit() {
        fn previous(samples: &[f32], rate: u32) -> SoundProfile {
            let mut sum = 0.0;
            let mut delta = 0.0;
            let mut last = 0.0;
            let mut block_sum = 0.0;
            let mut block_len = 0;
            let mut levels = Vec::new();
            for &value in samples {
                let x = if value.is_finite() {
                    f64::from(value)
                } else {
                    0.0
                };
                delta += (x - last).powi(2);
                last = x;
                sum += x * x;
                block_sum += x * x;
                block_len += 1;
                if block_len >= (rate / 100).max(1) {
                    levels.push((block_sum / f64::from(block_len)).sqrt());
                    block_sum = 0.0;
                    block_len = 0;
                }
            }
            let db = 10. * (sum / samples.len() as f64).max(1e-10).log10();
            let brightness =
                ((delta / sum.max(1e-10)).sqrt() * f64::from(rate) / 24000.).clamp(0., 1.);
            let onsets: Vec<_> = levels.windows(2).map(|p| (p[1] - p[0]).max(0.)).collect();
            let rms = (sum / samples.len() as f64).sqrt();
            let motion = onsets.iter().sum::<f64>() / (onsets.len().max(1) as f64 * rms.max(1e-8));
            let energy = (0.65 * ((db + 48.) / 40.).clamp(0., 1.) + 0.35 * (motion * 4.).min(1.))
                .clamp(0., 1.);
            let bpm = if onsets.len() < 800 {
                None
            } else {
                let mean = onsets.iter().sum::<f64>() / onsets.len() as f64;
                let centered: Vec<_> = onsets.iter().map(|value| value - mean).collect();
                let norm = centered.iter().map(|value| value * value).sum::<f64>();
                if norm < 1e-8 {
                    None
                } else {
                    let mut best = (0.0, 0);
                    for lag in 30..=100 {
                        let score = centered[lag..]
                            .iter()
                            .zip(&centered)
                            .map(|(a, b)| a * b)
                            .sum::<f64>()
                            / norm;
                        if score > best.0 {
                            best = (score, lag);
                        }
                    }
                    (best.0 > 0.075).then(|| (6000. / best.1 as f64).round())
                }
            };
            SoundProfile {
                id: "same".into(),
                bpm,
                brightness,
                energy,
                db,
            }
        }

        for rate in [8000, 44100] {
            let samples: Vec<f32> = (0..rate * 9)
                .map(|i| {
                    if i % 7777 == 0 {
                        f32::NAN
                    } else if i % (rate / 2) < rate / 100 {
                        0.6
                    } else {
                        ((i * 31 % 1021) as f32 / 1021. - 0.5) * 0.1
                    }
                })
                .collect();
            let expected = previous(&samples, rate);
            for packet_size in [1, 257, 8192] {
                let mut envelope = Envelope::default();
                for packet in samples.chunks(packet_size) {
                    envelope.push(rate, packet);
                }
                let actual = envelope.profile("same".into(), rate).unwrap();
                assert_eq!(actual.bpm, expected.bpm);
                assert_eq!(actual.brightness.to_bits(), expected.brightness.to_bits());
                assert_eq!(actual.energy.to_bits(), expected.energy.to_bits());
                assert_eq!(actual.db.to_bits(), expected.db.to_bits());
            }
        }
    }

    #[test]
    fn concurrent_requests_join_one_profile_flight() {
        let key = ProfileKey {
            database: PathBuf::from("/single-flight-test.sqlite3"),
            track_id: "same".into(),
            fingerprint: "fingerprint".into(),
        };
        let (leader, is_leader) = start_profile(&key);
        assert!(is_leader);
        let (follower, is_leader) = start_profile(&key);
        assert!(!is_leader);
        let waiter = std::thread::spawn(move || wait_for_profile(&follower));
        let profile = SoundProfile {
            id: "same".into(),
            bpm: Some(120.0),
            brightness: 0.5,
            energy: 0.6,
            db: -12.0,
        };
        finish_profile(&key, &leader, Some(Ok(profile)));
        assert_eq!(waiter.join().unwrap().unwrap().unwrap().bpm, Some(120.0));
        let (next, next_is_leader) = start_profile(&key);
        assert!(next_is_leader);
        finish_profile(&key, &next, None);
        // Drop a leader as if its decoder panicked; the follower must wake.
        let abandoned_key = ProfileKey {
            track_id: "other".into(),
            ..key
        };
        let (abandoned, is_leader) = start_profile(&abandoned_key);
        assert!(is_leader);
        let (abandoned_follower, is_leader) = start_profile(&abandoned_key);
        assert!(!is_leader);
        let waiter = std::thread::spawn(move || wait_for_profile(&abandoned_follower));
        drop(ProfileLeader::new(abandoned_key, abandoned));
        assert!(waiter.join().unwrap().is_none());
    }
    #[test]
    fn silence_is_not_a_beat() {
        let mut e = Envelope::default();
        e.push(8000, &[0.; 80000]);
        let p = e.profile("s".into(), 8000).unwrap();
        assert_eq!(p.bpm, None);
        assert_eq!(p.energy, 0.);
        assert!(p.db.is_finite());
    }
    #[test]
    fn level_and_brightness_are_independent_of_packet_boundaries() {
        let analyze = |period: usize, packet_size: usize| {
            let mut e = Envelope::default();
            let samples: Vec<f32> = (0..8000)
                .map(|i| if i % period < period / 2 { 0.1 } else { -0.1 })
                .collect();
            for packet in samples.chunks(packet_size) {
                e.push(8000, packet);
            }
            e.profile("signal".into(), 8000).unwrap()
        };
        let warm = analyze(80, 131);
        let bright = analyze(8, 131);
        assert!((warm.db + 20.).abs() < 0.001);
        assert_eq!(warm.db, bright.db);
        assert!(bright.brightness > warm.brightness);
        assert_eq!(bright.brightness, analyze(8, 8000).brightness);
    }
    #[test]
    fn detects_pulses_across_packets() {
        let mut e = Envelope::default();
        let samples: Vec<f32> = (0..96000)
            .map(|i| if i % 4000 < 80 { 0.5 } else { 0. })
            .collect();
        for packet in samples.chunks(511) {
            e.push(8000, packet);
        }
        assert_eq!(e.profile("p".into(), 8000).unwrap().bpm, Some(120.));
    }
}
