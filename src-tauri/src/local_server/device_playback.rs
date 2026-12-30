use super::{
    current_unix_time_ms, enqueue_remote_command_locked, find_track_in_snapshot,
    json_response_with_headers, parse_json, query_param, text_response,
    update_favorite, RemotePlayerState, Request, SharedRemoteServerState,
};
use crate::{
    library,
    search_index::{self, LyricsMoodPlayRequest, LyricsMoodReference},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tauri::AppHandle;

const PRESENCE_TIMEOUT: Duration = Duration::from_secs(8);
const HANDOFF_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_TVS: usize = 24;
const MAX_HANDOFF_TRACKS: usize = 5_000;
const MAX_PARTY_ADDITIONS: usize = 100;

#[derive(Default)]
pub(super) struct DevicePlaybackState {
    televisions: HashMap<String, Instant>,
    outgoing: Option<OutgoingHandoff>,
    incoming: Option<IncomingHandoff>,
    desktop_state: Option<(RemotePlayerState, Instant)>,
    party: Option<PartySession>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaybackTransfer {
    track_id: String,
    queue_track_ids: Vec<String>,
    #[serde(default)]
    queue_index: Option<usize>,
    time: f64,
    playing: bool,
    album_id: Option<String>,
    playlist_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HandoffOffer {
    id: String,
    playback: PlaybackTransfer,
}

struct OutgoingHandoff {
    television_id: String,
    offer: HandoffOffer,
    expiration: Instant,
    completed: Option<bool>,
}

struct IncomingHandoff {
    id: String,
    television_id: String,
    playback: PlaybackTransfer,
    expiration: Instant,
    confirmed: bool,
}

#[derive(Default)]
struct PartySession {
    token: String,
    requests: HashMap<String, String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TvIdentity {
    television_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutgoingRequest {
    television_id: String,
    handoff_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OutgoingAck {
    television_id: String,
    handoff_id: String,
    success: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IncomingRequest {
    handoff_id: String,
    television_id: String,
    playback: PlaybackTransfer,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartyHostRequest {
    token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PartyAddRequest {
    request_id: String,
    track_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TvFavoriteRequest {
    track_id: String,
    is_favorite: bool,
}

impl DevicePlaybackState {
    pub(super) fn allows_guest(&self, request: &Request) -> bool {
        let Some(party) = &self.party else { return false };
        match (request.method.as_str(), request.path.as_str()) {
            ("GET", "/party") => true,
            ("GET", "/api/party/tracks") | ("POST", "/api/party/add") => {
                request.headers.get("x-musical-party-token") == Some(&party.token)
            }
            ("GET", path) => path.strip_prefix("/assets/").is_some_and(|name| {
                !name.is_empty() && !name.contains("..")
                    && name.bytes().all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
            }),
            _ => false,
        }
    }

    pub(super) fn clear_lan_sessions(&mut self) {
        self.televisions.clear();
        self.outgoing = None;
        self.incoming = None;
        self.party = None;
    }

    pub(super) fn publish_desktop_state(&mut self, state: &RemotePlayerState) {
        if let Some(handoff) = self.incoming.as_mut() {
            if handoff.expiration > Instant::now()
                && handoff.playback.matches_published_state(state)
            {
                handoff.confirmed = true;
            }
        }
        self.desktop_state = Some((state.clone(), Instant::now()));
    }

    fn renew_television(&mut self, id: String) -> Result<(), String> {
        validate_key(&id)?;
        self.televisions
            .retain(|_, seen| seen.elapsed() < PRESENCE_TIMEOUT);
        if self.televisions.len() >= MAX_TVS && !self.televisions.contains_key(&id) {
            return Err("too many connected televisions".to_owned());
        }
        self.televisions.insert(id, Instant::now());
        Ok(())
    }

    fn television_is_online(&self, id: &str) -> bool {
        self.televisions
            .get(id)
            .is_some_and(|seen| seen.elapsed() < PRESENCE_TIMEOUT)
    }

    fn current_desktop_state(&self) -> Result<&RemotePlayerState, String> {
        self.desktop_state
            .as_ref()
            .filter(|(_, updated)| updated.elapsed() < PRESENCE_TIMEOUT)
            .map(|(state, _)| state)
            .ok_or_else(|| "desktop player is unavailable".to_owned())
    }

    fn handoff_in_progress(&self) -> bool {
        let now = Instant::now();
        self.outgoing
            .as_ref()
            .is_some_and(|offer| offer.completed.is_none() && offer.expiration > now)
            || self
                .incoming
                .as_ref()
                .is_some_and(|offer| !offer.confirmed && offer.expiration > now)
    }
}

impl PlaybackTransfer {
    fn from_desktop(state: &RemotePlayerState) -> Result<Self, String> {
        let track_id = state
            .current_track_id
            .clone()
            .ok_or_else(|| "desktop has no selected track".to_owned())?;
        Ok(Self {
            track_id,
            queue_track_ids: state.queue_track_ids.clone(),
            queue_index: state.queue_index,
            time: state.current_time,
            playing: state.is_playing,
            album_id: state.playback_album_id.clone(),
            playlist_id: state.playback_playlist_id.clone(),
        })
    }

    fn matches_published_state(&self, state: &RemotePlayerState) -> bool {
        state.current_track_id.as_deref() == Some(self.track_id.as_str())
            && (self.queue_index.is_none() || self.queue_index == state.queue_index)
            && self.playing == state.is_playing
            && (state.current_time - self.time).abs() < if self.playing { 2.0 } else { 0.5 }
    }
}

pub(super) fn route(
    request: &Request,
    app: &AppHandle,
    remote: &SharedRemoteServerState,
) -> Option<Vec<u8>> {
    let path = request.path.as_str();
    if !matches!(
        path,
        "/api/tv/handoff"
            | "/api/tv/handoff/poll"
            | "/api/tv/handoff/ack"
            | "/api/tv/handoff/to-desktop"
            | "/api/tv/favorite"
            | "/api/tv/mood-mix"
            | "/api/party/host"
            | "/api/party/tracks"
            | "/api/party/add"
    ) {
        return None;
    }
    if matches!(path, "/api/tv/handoff" | "/api/party/host") && !request.is_local {
        return Some(text_response(
            403,
            "only the desktop manages device sessions",
        ));
    }
    if !remote.lock().is_ok_and(|state| {
        state.local_access_enabled || (state.guest_only && path.starts_with("/api/party/"))
    }) {
        return Some(text_response(403, "local network access is disabled"));
    }

    let result = match (request.method.as_str(), path) {
        ("GET", "/api/tv/handoff") => list_handoff_targets(remote),
        ("POST", "/api/tv/handoff") => {
            parse_json(&request.body).and_then(|body| offer_handoff(remote, body))
        }
        ("POST", "/api/tv/handoff/poll") => {
            parse_json(&request.body).and_then(|body| poll_television(remote, body))
        }
        ("POST", "/api/tv/handoff/ack") => {
            parse_json(&request.body).and_then(|body| acknowledge_television(remote, body))
        }
        ("POST", "/api/tv/handoff/to-desktop") => {
            parse_json(&request.body).and_then(|body| handoff_to_desktop(app, remote, body))
        }
        ("POST", "/api/tv/favorite") => {
            parse_json::<TvFavoriteRequest>(&request.body).and_then(|body| {
                update_favorite(
                    app,
                    remote,
                    &json!({ "trackId": body.track_id }),
                    body.is_favorite,
                )
            })
        }
        ("POST", "/api/tv/mood-mix") => {
            parse_json::<MoodMixRequest>(&request.body).and_then(|body| mood_mix(app, body))
        }
        ("GET", "/api/party/host") => party_host_status(remote),
        ("POST", "/api/party/host") => {
            parse_json(&request.body).and_then(|body| configure_party(remote, body))
        }
        ("GET", "/api/party/tracks") => party_search(app, remote, request),
        ("POST", "/api/party/add") => {
            parse_json(&request.body).and_then(|body| party_add(app, remote, request, body))
        }
        _ => return Some(text_response(405, "method not allowed")),
    };
    Some(match result {
        Ok(value) => json_response_with_headers(
            200,
            &value,
            &[("Cache-Control".to_owned(), "no-store".to_owned())],
        ),
        Err(error) => text_response(500, &error),
    })
}

fn list_handoff_targets(remote: &SharedRemoteServerState) -> Result<Value, String> {
    let state = remote.lock().map_err(|error| error.to_string())?;
    let devices = &state.device_playback;
    let mut televisions: Vec<_> = devices
        .televisions
        .keys()
        .filter(|id| devices.television_is_online(id))
        .collect();
    televisions.sort_unstable();
    let outgoing = devices.outgoing.as_ref().map(|handoff| {
        let status = match handoff.completed {
            Some(true) => "completed",
            Some(false) => "failed",
            None if handoff.expiration <= Instant::now() => "expired",
            None => "pending",
        };
        json!({ "id": handoff.offer.id, "status": status })
    });
    Ok(json!({ "televisions": televisions, "outgoing": outgoing }))
}

fn offer_handoff(remote: &SharedRemoteServerState, body: OutgoingRequest) -> Result<Value, String> {
    validate_key(&body.handoff_id)?;
    let mut state = remote.lock().map_err(|error| error.to_string())?;
    let devices = &mut state.device_playback;
    if !devices.television_is_online(&body.television_id) {
        return Err("television is offline".to_owned());
    }
    if devices.handoff_in_progress() {
        return Err("another handoff is in progress".to_owned());
    }
    let playback = PlaybackTransfer::from_desktop(devices.current_desktop_state()?)?;
    devices.outgoing = Some(OutgoingHandoff {
        television_id: body.television_id,
        offer: HandoffOffer {
            id: body.handoff_id,
            playback,
        },
        expiration: Instant::now() + HANDOFF_TIMEOUT,
        completed: None,
    });
    Ok(json!({ "accepted": true }))
}

fn poll_television(remote: &SharedRemoteServerState, body: TvIdentity) -> Result<Value, String> {
    let mut state = remote.lock().map_err(|error| error.to_string())?;
    let devices = &mut state.device_playback;
    let id = body.television_id;
    let offer = devices
        .outgoing
        .as_ref()
        .filter(|offer| {
            offer.television_id == id
                && offer.completed.is_none()
                && offer.expiration > Instant::now()
        })
        .map(|offer| offer.offer.clone());
    let desktop = devices
        .incoming
        .as_ref()
        .filter(|handoff| handoff.television_id == id)
        .map(|handoff| {
            let status = if handoff.confirmed {
                "completed"
            } else if handoff.expiration > Instant::now() {
                "pending"
            } else {
                "expired"
            };
            json!({ "id": handoff.id, "status": status })
        });
    devices.renew_television(id)?;
    Ok(json!({ "offer": offer, "toDesktop": desktop }))
}

fn acknowledge_television(
    remote: &SharedRemoteServerState,
    body: OutgoingAck,
) -> Result<Value, String> {
    let mut state = remote.lock().map_err(|error| error.to_string())?;
    let devices = &mut state.device_playback;
    let handoff = devices
        .outgoing
        .as_mut()
        .filter(|offer| {
            offer.television_id == body.television_id && offer.offer.id == body.handoff_id
        })
        .ok_or_else(|| "handoff no longer available".to_owned())?;
    if let Some(completed) = handoff.completed {
        return Ok(json!({ "completed": completed }));
    }
    if handoff.expiration <= Instant::now() {
        return Ok(json!({ "completed": false }));
    }
    handoff.completed = Some(body.success);
    let playback = handoff.offer.playback.clone();
    let should_pause = body.success
        && playback.playing
        && devices.current_desktop_state().is_ok_and(|desktop| {
            desktop.current_track_id.as_deref() == Some(playback.track_id.as_str())
                && desktop.is_playing
        });
    if should_pause {
        enqueue_remote_command_locked(
            &mut state,
            "pause",
            Some(json!({ "trackId": playback.track_id })),
        );
    }
    Ok(json!({ "completed": body.success }))
}

fn handoff_to_desktop(
    app: &AppHandle,
    remote: &SharedRemoteServerState,
    body: IncomingRequest,
) -> Result<Value, String> {
    validate_key(&body.handoff_id)?;
    let playback = validate_transfer(&library::load_snapshot(app)?, body.playback)?;
    let mut state = remote.lock().map_err(|error| error.to_string())?;
    let devices = &mut state.device_playback;
    if !devices.television_is_online(&body.television_id) {
        return Err("television is offline".to_owned());
    }
    devices.current_desktop_state()?;
    if devices.handoff_in_progress() {
        return Err("another handoff is in progress".to_owned());
    }
    let mut payload = serde_json::to_value(&playback).map_err(|error| error.to_string())?;
    payload["expiresAtMs"] =
        json!(current_unix_time_ms() + HANDOFF_TIMEOUT.as_secs_f64() * 1_000.0);
    devices.incoming = Some(IncomingHandoff {
        id: body.handoff_id,
        television_id: body.television_id,
        playback,
        expiration: Instant::now() + HANDOFF_TIMEOUT,
        confirmed: false,
    });
    enqueue_remote_command_locked(&mut state, "resume-handoff", Some(payload));
    Ok(json!({ "accepted": true }))
}

fn validate_transfer(
    snapshot: &library::LibrarySnapshot,
    mut playback: PlaybackTransfer,
) -> Result<PlaybackTransfer, String> {
    if !playback.time.is_finite()
        || playback.time < 0.0
        || playback.queue_track_ids.len() > MAX_HANDOFF_TRACKS
    {
        return Err("invalid playback transfer".to_owned());
    }
    let (album, track) = find_track_in_snapshot(snapshot, &playback.track_id)
        .ok_or_else(|| "track is unavailable in the desktop library".to_owned())?;
    if track.duration_seconds > 0 {
        playback.time = playback.time.min(track.duration_seconds as f64);
    }
    let tracks: std::collections::HashSet<_> = snapshot
        .albums
        .iter()
        .flat_map(|album| &album.tracks)
        .map(|track| track.id.as_str())
        .collect();
    let requested_index = playback.queue_index.filter(|index|
        playback.queue_track_ids.get(*index) == Some(&playback.track_id));
    let mut retained_index = None;
    let mut retained = Vec::new();
    for (index, id) in playback.queue_track_ids.into_iter().enumerate() {
        if !tracks.contains(id.as_str()) { continue; }
        if requested_index == Some(index) { retained_index = Some(retained.len()); }
        retained.push(id);
    }
    playback.queue_track_ids = retained;
    if !playback.queue_track_ids.contains(&playback.track_id) {
        playback
            .queue_track_ids
            .insert(0, playback.track_id.clone());
        retained_index = Some(0);
    }
    playback.queue_index = retained_index.or_else(|| playback.queue_track_ids.iter()
        .position(|id| id == &playback.track_id));
    playback.album_id = Some(album.id.clone());
    playback.playlist_id = playback
        .playlist_id
        .filter(|id| snapshot.playlists.iter().any(|playlist| &playlist.id == id));
    Ok(playback)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoodMixRequest {
    preset: String,
    library_id: Option<String>,
}

fn mood_mix(app: &AppHandle, body: MoodMixRequest) -> Result<Value, String> {
    if body.library_id.is_some() {
        library::load_snapshot_for_tv_library(app, body.library_id.as_deref())?;
    }
    let prompt = match body.preset.as_str() {
        "calm" => "calm peaceful reflective lyrics",
        "upbeat" => "upbeat hopeful energetic joyful lyrics",
        "melancholy" => "melancholy nostalgic bittersweet lyrics",
        _ => return Err("unknown mood preset".to_owned()),
    };
    let response = search_index::recommend_lyrics_by_mood(
        app,
        LyricsMoodPlayRequest {
            prompt: prompt.to_owned(),
            mood_strength: None,
            favorite_only: false,
            min_rating: None,
            genres: Vec::new(),
            artist: None,
            avoid_track_ids: Vec::new(),
            relative_to_current: None,
            duration_minutes: None,
            max_tracks_per_artist: 2,
            limit: 30,
        },
        LyricsMoodReference::Prompt,
    )?;
    let track_ids: Vec<_> = response
        .results
        .into_iter()
        .map(|track| track.track_id)
        .collect();
    Ok(json!({ "status": response.status, "trackIds": track_ids }))
}

fn party_host_status(remote: &SharedRemoteServerState) -> Result<Value, String> {
    let state = remote.lock().map_err(|error| error.to_string())?;
    Ok(json!({ "token": state.device_playback.party.as_ref().map(|party| &party.token) }))
}

fn configure_party(
    remote: &SharedRemoteServerState,
    body: PartyHostRequest,
) -> Result<Value, String> {
    let mut state = remote.lock().map_err(|error| error.to_string())?;
    if !state.local_access_enabled && !state.guest_only {
        return Err("Party access is disabled".to_owned());
    }
    if let Some(token) = body.token.as_ref() {
        validate_key(token)?;
    }
    state.device_playback.party = body.token.map(|token| PartySession {
        token,
        ..Default::default()
    });
    Ok(json!({ "token": state.device_playback.party.as_ref().map(|party| &party.token) }))
}

fn party_search(
    app: &AppHandle,
    remote: &SharedRemoteServerState,
    request: &Request,
) -> Result<Value, String> {
    let token = request.headers.get("x-musical-party-token");
    let access = || -> Result<(), String> {
        let state = remote.lock().map_err(|error| error.to_string())?;
        active_party(state.device_playback.party.as_ref(), token).map(|_| ())
    };
    access()?;
    let query = query_param(&request.query, "q").unwrap_or_default();
    if query.chars().count() > 120 {
        return Err("search query is too long".to_owned());
    }
    let tracks = library::device_playback::search_party_tracks(app, &query)?;
    access()?;
    Ok(json!({ "tracks": tracks }))
}

fn party_add(
    app: &AppHandle,
    remote: &SharedRemoteServerState,
    request: &Request,
    body: PartyAddRequest,
) -> Result<Value, String> {
    validate_key(&body.request_id)?;
    let token = request.headers.get("x-musical-party-token");
    {
        let state = remote.lock().map_err(|error| error.to_string())?;
        active_party(state.device_playback.party.as_ref(), token)?;
    }
    library::load_track_file_path(app, &body.track_id)?;
    let mut state = remote.lock().map_err(|error| error.to_string())?;
    state.device_playback.current_desktop_state()?;
    active_party(state.device_playback.party.as_ref(), token)?;
    let party = state
        .device_playback
        .party
        .as_mut()
        .ok_or_else(|| "party session is unavailable".to_owned())?;
    if !record_party_request(party, body.request_id, &body.track_id)? {
        return Ok(json!({ "added": true }));
    }
    enqueue_remote_command_locked(
        &mut state,
        "append-queue",
        Some(json!({ "queueTrackIds": [body.track_id], "placement": "end" })),
    );
    Ok(json!({ "added": true }))
}

fn active_party<'a>(
    party: Option<&'a PartySession>,
    token: Option<&String>,
) -> Result<&'a PartySession, String> {
    party
        .filter(|party| Some(&party.token) == token)
        .ok_or_else(|| "party session is unavailable".to_owned())
}

fn record_party_request(
    party: &mut PartySession,
    id: String,
    track_id: &str,
) -> Result<bool, String> {
    if let Some(accepted_track) = party.requests.get(&id) {
        return if accepted_track == track_id {
            Ok(false)
        } else {
            Err("request ID was already used".to_owned())
        };
    }
    if party.requests.len() >= MAX_PARTY_ADDITIONS {
        return Err("party queue addition limit reached".to_owned());
    }
    party.requests.insert(id, track_id.to_owned());
    Ok(true)
}

fn validate_key(value: &str) -> Result<(), String> {
    if value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        Ok(())
    } else {
        Err("invalid session key".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transfer_preserves_the_selected_duplicate_after_filtering_missing_tracks() {
        let track = |id: &str| library::TrackRecord {
            id: id.to_owned(), uuid: id.to_owned(), title: id.to_owned(),
            artist: "Artist".to_owned(), duration_seconds: 90,
            track_number: None, disc_number: None, file_path: format!("{id}.mp3"),
            has_lyrics: false, is_favorite: false, rating: None,
        };
        let snapshot = library::LibrarySnapshot {
            albums: vec![library::AlbumRecord {
                id: "album".to_owned(), group_key: "album".to_owned(),
                title: "Album".to_owned(), artist: "Artist".to_owned(),
                year: None, year_label: None, genre: None, artwork_path: None,
                tracks: vec![track("a"), track("b"), track("c")],
            }],
            playlists: Vec::new(), last_scan_path: None, database_path: String::new(),
        };
        let transfer = PlaybackTransfer {
            track_id: "a".to_owned(),
            queue_track_ids: ["missing", "a", "b", "a", "c"].map(str::to_owned).to_vec(),
            queue_index: Some(3), time: 0.0, playing: true,
            album_id: None, playlist_id: None,
        };
        let validated = validate_transfer(&snapshot, transfer).unwrap();
        assert_eq!(validated.queue_track_ids, vec!["a", "b", "a", "c"]);
        assert_eq!(validated.queue_index, Some(2));
        assert_eq!(validated.queue_track_ids[validated.queue_index.unwrap() + 1], "c");
    }

    #[test]
    fn guest_access_requires_a_live_party_and_limits_routes() {
        let mut devices = DevicePlaybackState::default();
        let mut request = Request {
            method: "GET".into(),
            path: "/party".into(),
            query: String::new(),
            headers: HashMap::new(),
            body: vec![],
            is_local: false,
        };
        assert!(!devices.allows_guest(&request));
        let token = "a".repeat(32);
        devices.party = Some(PartySession { token: token.clone(), ..Default::default() });
        assert!(devices.allows_guest(&request));
        request.path = "/assets/index-A_1.js".into();
        assert!(devices.allows_guest(&request));
        request.path = "/api/party/tracks".into();
        assert!(!devices.allows_guest(&request));
        request.headers.insert("x-musical-party-token".into(), token);
        assert!(devices.allows_guest(&request));
        for path in ["/", "/remote", "/tv", "/api/library_snapshot", "/api/media",
            "/api/party/host", "/api/player_state", "/api/player_command", "/mcp"] {
            request.path = path.into();
            assert!(!devices.allows_guest(&request));
        }
        request.path = "/api/party/add".into();
        assert!(!devices.allows_guest(&request));
        request.method = "POST".into();
        assert!(devices.allows_guest(&request));
        devices.clear_lan_sessions();
        assert!(!devices.allows_guest(&request));
    }

    #[test]
    fn party_requests_are_scoped_deduplicated_and_revocable() {
        let token = "a".repeat(32);
        let wrong_token = "b".repeat(32);
        let mut party = PartySession {
            token: token.clone(),
            ..Default::default()
        };
        assert!(active_party(Some(&party), Some(&token)).is_ok());
        assert!(active_party(Some(&party), Some(&wrong_token)).is_err());
        assert!(active_party(None, Some(&token)).is_err());
        assert!(record_party_request(&mut party, "phone-a".to_owned(), "track-a").unwrap());
        assert!(!record_party_request(&mut party, "phone-a".to_owned(), "track-a").unwrap());
        assert!(record_party_request(&mut party, "phone-a".to_owned(), "track-b").is_err());
        assert!(record_party_request(&mut party, "phone-b".to_owned(), "track-b").unwrap());
    }

    #[test]
    fn published_playback_must_match_track_position_and_pause_state() {
        let playback = PlaybackTransfer {
            track_id: "track-a".to_owned(),
            queue_track_ids: vec!["track-a".to_owned()],
            queue_index: None,
            time: 42.5,
            playing: false,
            album_id: None,
            playlist_id: None,
        };
        let mut state = RemotePlayerState {
            selected_album_id: None,
            playback_album_id: None,
            playback_playlist_id: None,
            current_track_id: Some("track-a".to_owned()),
            queue_track_ids: vec!["track-a".to_owned()],
            queue_index: None,
            is_playing: false,
            is_shuffle: false,
            repeat_mode: "off".to_owned(),
            current_time: 0.0,
            volume: 0.5,
        };
        assert!(!playback.matches_published_state(&state));
        state.current_time = 42.5;
        assert!(playback.matches_published_state(&state));
        state.is_playing = true;
        assert!(!playback.matches_published_state(&state));
    }

    #[test]
    fn handoff_offer_pauses_only_after_ack_from_the_selected_television() {
        let television_id = "a".repeat(32);
        let other_television = "b".repeat(32);
        let handoff_id = "c".repeat(32);
        let mut state = super::super::RemoteServerState::default();
        let mut desktop = super::super::empty_remote_player_state();
        desktop.current_track_id = Some("now-playing".to_owned());
        desktop.queue_track_ids = vec!["now-playing".to_owned(), "up-next".to_owned()];
        desktop.current_time = 52.3;
        desktop.is_playing = true;
        state.device_playback.publish_desktop_state(&desktop);
        let remote = std::sync::Arc::new(super::super::RemoteServerStateStore::new(state));
        poll_television(
            &remote,
            TvIdentity {
                television_id: television_id.clone(),
            },
        )
        .unwrap();
        offer_handoff(
            &remote,
            OutgoingRequest {
                television_id: television_id.clone(),
                handoff_id: handoff_id.clone(),
            },
        )
        .unwrap();

        let other_status = poll_television(
            &remote,
            TvIdentity {
                television_id: other_television.clone(),
            },
        )
        .unwrap();
        assert!(other_status["offer"].is_null());
        let selected_status = poll_television(
            &remote,
            TvIdentity {
                television_id: television_id.clone(),
            },
        )
        .unwrap();
        assert_eq!(selected_status["offer"]["playback"]["time"], 52.3);
        assert_eq!(
            selected_status["offer"]["playback"]["queueTrackIds"],
            json!(["now-playing", "up-next"])
        );
        assert!(acknowledge_television(
            &remote,
            OutgoingAck {
                television_id: other_television,
                handoff_id: handoff_id.clone(),
                success: true
            }
        )
        .is_err());
        assert!(remote.lock().unwrap().commands.is_empty());

        for _ in 0..2 {
            acknowledge_television(
                &remote,
                OutgoingAck {
                    television_id: television_id.clone(),
                    handoff_id: handoff_id.clone(),
                    success: true,
                },
            )
            .unwrap();
        }
        let state = remote.lock().unwrap();
        assert_eq!(state.commands.len(), 1);
        assert_eq!(state.commands[0].command_type, "pause");
        assert_eq!(
            state.commands[0].payload.as_ref().unwrap()["trackId"],
            "now-playing"
        );
    }
}
