//! Lore 0.16 cancel tokens on a real Lore server. Opt-in like `server.rs` (never the team server).

use tome_core::{CancelToken, Repository, cancelled, model};

#[test]
fn a_cancelled_token_stops_reads() {
    let Some(server) = std::env::var("TOME_TEST_SERVER").ok().filter(|s| !s.is_empty()) else {
        eprintln!("skipped: TOME_TEST_SERVER is not set");
        return;
    };
    assert!(!server.contains(":41337"), "use a throwaway server");
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("tome-cancel-{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let mut repo = Repository::open(dir.to_string_lossy().to_string());
    repo.identity = "tome-tester".into();
    assert!(repo.create(&format!("{server}/cancel-{stamp}")).ok());
    std::fs::write(dir.join("a.txt"), b"a\n").unwrap();
    assert!(repo.scan_status().ok());
    assert!(repo.stage(&["a.txt".to_string()]).ok());
    assert!(repo.commit("v1").ok());

    // A token nobody cancelled changes nothing.
    let token = CancelToken::new();
    repo.cancel = token.id();
    let history = repo.history("", 10);
    assert!(history.ok(), "{}", history.error);
    assert_eq!(model::history(&history).len(), 1);

    // Once cancelled, a call ends as cancelled instead of running.
    token.cancel();
    let after = repo.history("", 10);
    assert!(cancelled(&after), "status {} {}", after.status, after.error);

    // Another token works again.
    let fresh = CancelToken::new();
    repo.cancel = fresh.id();
    assert!(repo.history("", 10).ok());
}
