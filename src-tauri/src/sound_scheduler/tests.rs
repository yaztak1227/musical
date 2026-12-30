use super::*;
use rusqlite::{params, Connection};
use std::fs;

const DAY: i64 = 86_400_000;
const NOW: i64 = 100 * DAY;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "musical-priority-{}-{:?}",
            std::process::id(),
            thread::current().id()
        ));
        fs::create_dir_all(&path).unwrap();
        let f = Self(path.join("library.sqlite3"));
        f.db().execute_batch("CREATE TABLE library_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE tracks(uuid TEXT PRIMARY KEY, album_group_key TEXT,artist TEXT,file_md5 TEXT);
            CREATE TABLE track_user_state(track_uuid TEXT PRIMARY KEY,is_favorite INTEGER,rating INTEGER);").unwrap();
        f
    }
    fn db(&self) -> Connection {
        Connection::open(&self.0).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(self.0.parent().unwrap()).unwrap();
    }
}

fn request(action: Action) -> Request {
    Request {
        library_path: "/music".into(),
        action,
        priority_ids: vec!["next".into()],
        playing: false,
        buffering: false,
    }
}

#[test]
fn auto_start_deadline_survives_sync_and_stops_persist() {
    let f = Fixture::new();
    let mut work = Work::default();
    let start = Instant::now();
    work.configure(f.0.clone(), request(Action::Sync), false, start);
    work.configure(
        f.0.clone(),
        request(Action::Refresh),
        false,
        start + Duration::from_secs(4),
    );
    assert_eq!(work.delay(start), Some(START_DELAY));
    assert_eq!(work.delay(start + START_DELAY), Some(Duration::ZERO));
    work.configure(f.0.clone(), request(Action::Stop), true, start);
    work.configure(f.0.clone(), request(Action::Refresh), true, start);
    assert!(work.delay(start + START_DELAY).is_none());
    assert!(queue::pause_setting(&f.0, Some(true)).unwrap());
    assert!(queue::pause_setting(&f.0, None).unwrap());
    assert!(!queue::pause_setting(&f.0, Some(false)).unwrap());
    work.configure(f.0.clone(), request(Action::Start), false, start);
    assert_eq!(work.delay(start), Some(Duration::ZERO));
    let mut play = request(Action::Sync);
    play.playing = true;
    work.configure(f.0.clone(), play, false, start);
    assert_eq!(work.delay(start), Some(Duration::from_secs(2)));
    work.buffering = true;
    assert!(work.delay(start + START_DELAY).is_none());
    work.configure("other".into(), request(Action::Sync), true, start);
    assert!(work.status.paused);
    assert!(work.delay(start + START_DELAY).is_none());
}

#[test]
fn priority_uses_cached_history_but_skips_valid_profiles_and_disabled_history() {
    let f = Fixture::new();
    let db = f.db();
    db.execute_batch(
        "INSERT INTO tracks VALUES
      ('fav','album1','x','1'), ('next','album2','y','1'), ('heard','album3','z','1'),
      ('sibling','album3','z','2'),('artist','album4','z','1'), ('old','album5','q','1');
      INSERT INTO track_user_state VALUES('fav',1,4);
      CREATE TABLE playback_history(track_uuid TEXT,played_at INTEGER);
      CREATE TABLE track_catalog(uuid TEXT PRIMARY KEY,added_at INTEGER);
      INSERT INTO track_catalog VALUES('next',100);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO playback_history VALUES('heard',?1),('old',?2)",
        params![NOW - DAY, NOW - 31 * DAY],
    )
    .unwrap();
    let profiles = Connection::open(f.0.with_file_name("sound_profiles.sqlite3")).unwrap();
    profiles
        .execute_batch(
            "CREATE TABLE profiles_v1(id TEXT PRIMARY KEY,fingerprint TEXT);
      INSERT INTO profiles_v1 VALUES('heard','1'),('sibling','1');",
        )
        .unwrap();
    let mut q = Queue::load(&f.0, NOW).unwrap();
    assert_eq!((q.total, q.len()), (6, 5));
    assert_eq!(q.next(&["next".into()], 0).as_deref(), Some("next"));
    assert_eq!(q.next(&[], 1).as_deref(), Some("sibling"));
    assert_eq!(q.next(&[], 2).as_deref(), Some("artist"));
    assert_eq!(q.next(&[], 3).as_deref(), Some("fav"));
    assert_eq!(q.next(&[], 4).as_deref(), Some("old"));
    assert!(q.next(&[], 5).is_none());
    db.execute_batch("INSERT INTO library_settings VALUES('listening_history_enabled','false')")
        .unwrap();
    let mut q = Queue::load(&f.0, NOW).unwrap();
    assert_eq!(q.next(&[], 0).as_deref(), Some("fav"));
    assert_eq!(q.next(&[], 1).as_deref(), Some("next"));
}

#[test]
fn legacy_catalog_and_tenth_oldest_slot_and_retry_exclusion() {
    let f = Fixture::new();
    let db = f.db();
    db.execute_batch(
        "INSERT INTO tracks VALUES('a','1','x','1'),('b','1','x','2'),('c','1','x','3');
        INSERT INTO track_user_state VALUES ('b',1,5);",
    )
    .unwrap();
    let mut q = Queue::load(&f.0, NOW).unwrap();
    assert_eq!(q.next(&[], 9).as_deref(), Some("a"));
    assert_eq!(q.next(&[], 10).as_deref(), Some("b"));
    let mut work = Work::default();
    work.active.insert(Arc::from("b"));
    work.failed.insert(Arc::from("a"));
    work.install(Queue::load(&f.0, NOW).unwrap());
    assert_eq!(
        (
            work.queue.len(),
            work.status.total,
            work.status.failed,
            work.status.completed
        ),
        (1, 3, 1, 0)
    );
    assert_eq!(work.queue.next(&[], 0).as_deref(), Some("c"));
}

#[test]
fn late_completion_cannot_consume_requeued_id_in_reopened_library() {
    let mut work = Work::default();
    let old: Arc<str> = Arc::from("same");
    let new: Arc<str> = Arc::from("same");
    work.active.insert(new.clone());
    work.status.total = 1;
    assert!(!work.finish(old, false));
    assert_eq!(work.active.len(), 1);
    assert!(work.failed.is_empty());
    assert!(work.finish(new, true));
    assert_eq!(work.status.completed, 1);
    assert!(!work.status.running);
}
