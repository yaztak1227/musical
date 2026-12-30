//! Desktop sound profile scheduling. All large reads and audio work run off the UI thread.
mod queue;
mod resources;
#[cfg(test)]
mod tests;

use crate::{discovery, library, search_index};
use queue::Queue;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Listener, Manager};

const START_DELAY: Duration = Duration::from_secs(10);
const STATUS_EVENT: &str = "musical-sound-analysis-status";

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Action {
    Sync,
    Refresh,
    Start,
    Stop,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    library_path: String,
    action: Action,
    priority_ids: Vec<String>,
    playing: bool,
    buffering: bool,
}

#[derive(Default, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    library_path: String,
    running: bool,
    paused: bool,
    total: usize,
    completed: usize,
    failed: usize,
}

#[derive(Default)]
struct Work {
    db: PathBuf,
    status: Status,
    queue: Queue,
    active: HashSet<Arc<str>>,
    failed: HashSet<Arc<str>>,
    priority: Vec<String>,
    playing: bool,
    buffering: bool,
    ready: Option<Instant>,
    resume: Option<Instant>,
    revision: u64,
    reload: bool,
    turn: usize,
    last_progress: Option<Instant>,
}

impl Work {
    fn configure(&mut self, db: PathBuf, mut request: Request, paused: bool, now: Instant) {
        if self.db != db || self.ready.is_none() {
            *self = Self {
                db,
                ready: Some(now + START_DELAY),
                reload: true,
                revision: self.revision + 1,
                status: Status {
                    library_path: request.library_path.clone(),
                    paused,
                    ..Default::default()
                },
                ..Default::default()
            };
        }
        request.priority_ids.truncate(8);
        if request.playing
            && (!self.playing || self.priority.first() != request.priority_ids.first())
        {
            self.resume = Some(now + Duration::from_secs(2));
        }
        self.playing = request.playing;
        self.buffering = request.buffering;
        self.priority = request.priority_ids;
        match request.action {
            Action::Stop => {
                self.status.paused = true;
                self.status.running = false;
                self.revision += 1;
                self.reload = false;
            }
            Action::Start | Action::Refresh => {
                if request.action == Action::Start {
                    self.status.paused = false;
                    self.status.running = true;
                    self.ready = Some(now);
                }
                self.failed.clear();
                self.status.failed = 0;
                self.revision += 1;
                self.reload = true;
            }
            Action::Sync => {}
        }
    }

    fn install(&mut self, mut queue: Queue) {
        for id in self.active.iter().chain(&self.failed) {
            queue.remove(id);
        }
        self.queue = queue;
        self.reload = false;
        self.status.total = self.queue.total;
        self.update_progress();
    }

    fn update_progress(&mut self) {
        self.status.failed = self.failed.len();
        self.status.completed = self
            .status
            .total
            .saturating_sub(self.queue.len() + self.active.len() + self.failed.len());
        self.status.running =
            !self.status.paused && (self.queue.len() > 0 || !self.active.is_empty());
    }

    fn finish(&mut self, id: Arc<str>, ok: bool) -> bool {
        // Switching A -> B -> A may put the same relative path back in flight.
        // Only the worker that owns this exact queue entry may finish it.
        if !self
            .active
            .get(&id)
            .is_some_and(|running| Arc::ptr_eq(running, &id))
        {
            return false;
        }
        self.active.remove(&id);
        if !ok {
            self.failed.insert(id);
        }
        self.update_progress();
        if self.active.is_empty() && self.queue.len() == 0 {
            // Discard the stale entries in the fairness index after the final job.
            self.queue = Queue::default();
        }
        true
    }

    fn available(&self, now: Instant) -> bool {
        !self.status.paused && self.ready.is_some_and(|deadline| now >= deadline)
    }
    fn delay(&self, now: Instant) -> Option<Duration> {
        if self.status.paused
            || self.ready.is_none()
            || (!self.reload && self.queue.len() == 0)
            || self.buffering
        {
            return None;
        }
        let mut until = self.ready.unwrap();
        if self.playing {
            if let Some(resume) = self.resume {
                until = until.max(resume);
            }
        }
        Some(until.saturating_duration_since(now))
    }
}

#[derive(Default)]
struct Scheduler {
    work: Mutex<Work>,
    changed: Condvar,
}

pub(crate) fn start(app: &AppHandle) -> std::io::Result<()> {
    let scheduler = Arc::new(Scheduler::default());
    let worker = scheduler.clone();
    let handle = app.clone();
    thread::Builder::new()
        .name("musical-sound-scheduler".into())
        .spawn(move || worker.run(handle))?;
    app.manage(scheduler.clone());
    app.listen("musical-listening-history-changed", move |_| {
        let Ok(mut work) = scheduler.work.lock() else {
            return;
        };
        if !work.status.paused && (work.reload || work.queue.len() > 0) {
            work.reload = true;
            work.revision += 1;
            scheduler.changed.notify_one();
        }
    });
    Ok(())
}

// Arm the timer as soon as the desktop has loaded its catalog. Hidden WebViews
// can defer requestAnimationFrame and therefore the first playback sync.
pub(crate) fn library_loaded(app: &AppHandle, database_path: &str) {
    let Some(scheduler) = app.try_state::<Arc<Scheduler>>() else {
        return;
    };
    let db = Path::new(database_path);
    let Some(root) = db.parent().and_then(Path::parent) else {
        return;
    };
    let Ok(mut work) = scheduler.work.lock() else {
        return;
    };
    if work.db == db && work.ready.is_some() {
        return;
    }
    let Ok(paused) = queue::pause_setting(db, None) else {
        log::warn!("Could not read sound analysis preference");
        return;
    };
    work.configure(
        db.to_owned(),
        Request {
            action: Action::Sync,
            library_path: root.to_string_lossy().into_owned(),
            priority_ids: Vec::new(),
            playing: false,
            buffering: false,
        },
        paused,
        Instant::now(),
    );
    log::info!("Sound analysis catalog loaded, paused={paused}");
    scheduler.changed.notify_one();
}

// A streaming request may service a queued profile in the same decoder pass.
pub(crate) fn wants_profile(app: &AppHandle, track_id: &str) -> bool {
    let Some(scheduler) = app.try_state::<Arc<Scheduler>>() else {
        return false;
    };
    let Ok(work) = scheduler.work.lock() else {
        return false;
    };
    work.available(Instant::now())
        && (work.queue.contains(track_id) || work.active.contains(track_id))
}

#[tauri::command]
pub(crate) async fn configure_sound_analysis(
    app: AppHandle,
    request: Request,
) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let scheduler = app
            .try_state::<Arc<Scheduler>>()
            .ok_or("sound scheduler unavailable")?;
        let db = library::current_database_path(&app)?.ok_or("library.error.noLibraryScanned")?;
        if db.parent().and_then(Path::parent) != Some(Path::new(&request.library_path)) {
            return Err("library.error.noLibraryScanned".to_owned());
        }
        let mut work = scheduler.work.lock().map_err(|e| e.to_string())?;
        let change = match request.action {
            Action::Start => Some(false),
            Action::Stop => Some(true),
            _ => None,
        };
        let paused = if change.is_some() || db != work.db {
            queue::pause_setting(&db, change).map_err(|e| e.to_string())?
        } else {
            work.status.paused
        };
        if work.priority.is_empty() && !request.priority_ids.is_empty() {
            log::info!("Sound analysis received playback priorities");
        }
        work.configure(db, request, paused, Instant::now());
        let status = work.status.clone();
        scheduler.changed.notify_one();
        Ok(status)
    })
    .await
    .map_err(|e| e.to_string())?
}

impl Scheduler {
    fn run(self: Arc<Self>, app: AppHandle) {
        let mut budget = resources::Budget::default();
        loop {
            let mut work = self.work.lock().unwrap();
            let now = Instant::now();
            match work.delay(now) {
                None => {
                    drop(self.changed.wait(work).unwrap());
                    continue;
                }
                Some(wait) if !wait.is_zero() => {
                    drop(self.changed.wait_timeout(work, wait).unwrap());
                    continue;
                }
                _ => {}
            }
            let db = work.db.clone();
            let revision = work.revision;
            if work.reload {
                drop(work);
                let millis = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as i64;
                let started = Instant::now();
                let result = Queue::load(&db, millis);
                work = self.work.lock().unwrap();
                if work.revision != revision {
                    continue;
                }
                match result {
                    Ok(queue) => {
                        work.install(queue);
                        log::info!(
                            "Sound analysis queue ready: {} pending of {}, {} ms",
                            work.queue.len(),
                            work.status.total,
                            started.elapsed().as_millis()
                        );
                    }
                    Err(error) => {
                        log::warn!("Could not prepare sound analysis: {error}");
                        work.status.running = false;
                        work.ready = Some(Instant::now() + Duration::from_secs(30));
                    }
                }
                let _ = app.emit(STATUS_EVENT, &work.status);
                continue;
            }
            // Probe storage/power only while there is work. Never hold the scheduler
            // lock while checking the OS, scanning the catalog or decoding a file.
            if work.active.len() >= 4 || (work.playing && !work.active.is_empty()) {
                drop(self.changed.wait(work).unwrap());
                continue;
            }
            let playing = work.playing;
            drop(work);
            let limit = if playing || search_index::refresh_in_progress() {
                1
            } else {
                budget.limit(&db)
            };
            let current = library::current_database_path(&app).ok().flatten();
            work = self.work.lock().unwrap();
            if revision != work.revision || work.delay(Instant::now()) != Some(Duration::ZERO) {
                continue;
            }
            if current.as_ref() != Some(&db) {
                work.status.running = false;
                work.ready = None;
                let _ = app.emit(STATUS_EVENT, &work.status);
                continue;
            }
            if work.active.len() >= limit || (work.playing && !work.active.is_empty()) {
                drop(self.changed.wait(work).unwrap());
                continue;
            }
            let work = &mut *work;
            let Some(id) = work.queue.next(&work.priority, work.turn) else {
                continue;
            };
            work.turn += 1;
            work.active.insert(id.clone());
            let worker = self.clone();
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let ok = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    discovery::analyze_for_library(&handle, &db, &id)
                }))
                .is_ok_and(|result| result.is_ok());
                let mut work = worker.work.lock().unwrap();
                if work.db != db || !work.finish(id, ok) {
                    return;
                }
                if !work.status.running && !work.status.paused {
                    log::info!(
                        "Sound analysis finished: {} available, {} failed",
                        work.status.completed,
                        work.status.failed
                    );
                }
                if !work.status.running
                    || work
                        .last_progress
                        .is_none_or(|at| at.elapsed() >= Duration::from_millis(250))
                {
                    let _ = handle.emit(STATUS_EVENT, &work.status);
                    work.last_progress = Some(Instant::now());
                }
                worker.changed.notify_one();
            });
        }
    }
}
