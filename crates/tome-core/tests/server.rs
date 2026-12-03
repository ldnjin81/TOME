//! End to end against a real Lore server. Opt-in: set TOME_TEST_SERVER (e.g. lore://127.0.0.1:41437)
//! to a throwaway server, such as `loreserver` run with no config on its own ports:
//! `LORE__SERVER__GRPC__PORT=41437 LORE__SERVER__QUIC__PORT=41437 LORE__SERVER__HTTP__PORT=41439 loreserver`.

use tome_core::{model, CallResult, Repository};

fn server() -> Option<String> {
    let server = std::env::var("TOME_TEST_SERVER").ok().filter(|s| !s.is_empty())?;
    // 41337 is Lore's default port, where a real server listens: tests create repositories,
    // so they must never run there.
    assert!(!server.contains(":41337"), "TOME_TEST_SERVER {server} looks like the team server; run a throwaway loreserver on another port");
    Some(server)
}

fn ok(result: CallResult, what: &str) -> CallResult {
    assert!(result.ok(), "{what} failed: status {} {}", result.status, result.error);
    result
}

fn temp_dir(name: &str) -> std::path::PathBuf {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("tome-{name}-{}-{stamp}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn commit_push_lock_and_view() {
    let Some(server) = server() else {
        eprintln!("skipped: TOME_TEST_SERVER is not set");
        return;
    };
    let dir = temp_dir("work");
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    let url = format!("{server}/tome-test-{stamp}");
    let mut repo = Repository::open(dir.to_string_lossy().to_string());
    // On a server without authentication, this name is the author and the lock owner.
    repo.identity = "tome-tester".into();
    ok(repo.create(&url), "create");

    // New files show up after a scan, then stage and commit them as a draft.
    std::fs::create_dir_all(dir.join("Content")).unwrap();
    std::fs::write(dir.join("Content/Hero.uasset"), b"asset v1").unwrap();
    std::fs::write(dir.join("README.txt"), b"hello").unwrap();
    let status = model::status(&ok(repo.scan_status(), "scan")).unwrap();
    let mut paths: Vec<String> = status.files.iter().filter(|f| !f.directory).map(|f| f.path.clone()).collect();
    paths.sort();
    assert_eq!(paths, ["Content/Hero.uasset", "README.txt"], "{status:?}");
    ok(repo.stage(&paths), "stage");
    let committed = ok(repo.commit("첫 커밋"), "commit");
    let revision = committed.data("revisionCommitRevision").next().expect("committed revision");
    assert_eq!(revision["revisionNumber"], 1, "a draft gets a revision number: {revision}");
    let status = model::status(&ok(repo.status(), "status")).unwrap();
    assert!(status.local_ahead, "the draft is not pushed yet: {status:?}");

    // Push, then the history has the revision with its message.
    ok(repo.push(&status.branch_name), "push");
    let status = model::status(&ok(repo.status(), "status after push")).unwrap();
    assert!(!status.local_ahead, "{status:?}");
    let history = model::history(&ok(repo.history(&status.branch_name, 10), "history"));
    assert_eq!(history[0].message, "첫 커밋");
    assert_eq!(history[0].author, "tome-tester", "{:?}", history[0]);

    // Locks: acquire, see it in the team list, release.
    let asset = vec!["Content/Hero.uasset".to_string()];
    ok(repo.lock(&status.branch_name, &asset), "lock");
    let locks = model::locks(&ok(repo.locks(&status.branch_name), "locks"));
    assert_eq!(locks.len(), 1, "{locks:?}");
    assert_eq!(locks[0].path, "Content/Hero.uasset");
    // The server takes a lock's owner from the login token only, so a server without
    // authentication records "<unknown>" whatever identity the client sends.
    assert_eq!(locks[0].owner, "<unknown>");
    ok(repo.unlock(&status.branch_name, &asset), "unlock");
    assert!(model::locks(&ok(repo.locks(&status.branch_name), "locks after unlock")).is_empty());

    // A view that leaves out Content/ removes the clean file; clearing it brings the file back.
    std::fs::write(dir.join("Content/Notes.txt"), "draft").unwrap();
    let change = repo.apply_view(&["/Content/".to_string()]).unwrap();
    assert_eq!(change.removed, vec!["Content/Hero.uasset".to_string()]);
    assert_eq!(change.kept, vec!["Content/Notes.txt".to_string()], "untracked file is kept");
    assert!(!dir.join("Content/Hero.uasset").exists());
    let after = model::status(&ok(repo.scan_status(), "scan with view")).unwrap();
    assert!(after.files.iter().all(|f| f.path != "Content/Hero.uasset"), "{:?}", after.files);

    assert_eq!(repo.view(), vec!["/Content/".to_string()], "Lore keeps the new view");

    let change = repo.apply_view(&[]).unwrap();
    assert_eq!(change.restored, vec!["Content/Hero.uasset".to_string()]);
    assert!(dir.join("Content/Hero.uasset").exists());
    assert!(dir.join("Content/Notes.txt").exists());
    assert!(repo.view().iter().all(|l| l.trim().is_empty()), "{:?}", repo.view());

    // A tracked file with local edits stays, with its edits, when the view leaves it out.
    std::fs::write(dir.join("Content/Hero.uasset"), b"edited asset").unwrap();
    let change = repo.apply_view(&["/Content/".to_string()]).unwrap();
    assert!(change.kept.contains(&"Content/Hero.uasset".to_string()), "{change:?}");
    assert_eq!(std::fs::read(dir.join("Content/Hero.uasset")).unwrap(), b"edited asset");
    repo.apply_view(&[]).unwrap();
    ok(repo.reset_files(&["Content/Hero.uasset".to_string()]), "revert the edit");

    // The server lists the repository, and a clone of it gets the committed files.
    let root = server.as_str();
    let listed = model::repositories(&ok(tome_core::list_repositories(root, ""), "list"));
    let name = url.rsplit('/').next().unwrap();
    assert!(listed.iter().any(|r| r.name == name), "{listed:?}");
    let copy = dir.with_extension("clone");
    let cloned = Repository::open(copy.to_string_lossy().to_string());
    ok(cloned.clone_from(&url, ""), "clone");
    assert_eq!(std::fs::read(copy.join("Content/Hero.uasset")).unwrap(), b"asset v1");
    std::fs::remove_dir_all(&copy).ok();
}

#[test]
fn add_to_ignore_hides_a_new_file() {
    let Some(server) = server() else {
        eprintln!("skipped: TOME_TEST_SERVER is not set");
        return;
    };
    let dir = temp_dir("ignore");
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    let mut repo = Repository::open(dir.to_string_lossy().to_string());
    repo.identity = "tome-tester".into();
    ok(repo.create(&format!("{server}/tome-ignore-{stamp}")), "create");

    std::fs::create_dir_all(dir.join("Saved/Logs")).unwrap();
    std::fs::write(dir.join("Saved/Logs/run [1].log"), b"log").unwrap();
    std::fs::write(dir.join("keep.txt"), b"keep").unwrap();
    let listed = |repo: &Repository| -> Vec<String> {
        let status = model::status(&ok(repo.scan_status(), "scan")).unwrap();
        let mut paths: Vec<String> = status.files.iter().filter(|f| !f.directory).map(|f| f.path.clone()).collect();
        paths.sort();
        paths
    };
    assert_eq!(listed(&repo), ["Saved/Logs/run [1].log", "keep.txt"]);

    // The escaped, anchored line matches the file with brackets in its name, and only it.
    assert!(repo.add_to_ignore("Saved/Logs/run [1].log").unwrap());
    assert!(!repo.add_to_ignore("Saved/Logs/run [1].log").unwrap(), "a second add changes nothing");
    let listed_now = listed(&repo);
    assert!(listed_now.iter().all(|p| p != "Saved/Logs/run [1].log"), "{listed_now:?}");
    assert!(listed_now.contains(&"keep.txt".to_string()), "{listed_now:?}");
}

#[test]
fn revert_undoes_a_revision_or_changes_nothing_on_a_conflict() {
    let Some(server) = server() else {
        eprintln!("skipped: TOME_TEST_SERVER is not set");
        return;
    };
    let dir = temp_dir("revert");
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    let mut repo = Repository::open(dir.to_string_lossy().to_string());
    repo.identity = "tome-tester".into();
    ok(repo.create(&format!("{server}/tome-revert-{stamp}")), "create");
    let commit = |repo: &Repository, text: &str, message: &str| -> String {
        std::fs::write(dir.join("a.txt"), text).unwrap();
        ok(repo.scan_status(), "scan");
        ok(repo.stage(&["a.txt".to_string()]), "stage");
        ok(repo.commit(message), "commit");
        model::status(&ok(repo.status(), "status")).unwrap().revision
    };
    commit(&repo, "one\n", "one");
    let two = commit(&repo, "one\ntwo\n", "two");

    // Reverting "two" makes a new revision with the file as it was before it.
    repo.revert_revision(&two, "Revert two").expect("revert");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\n");
    let status = model::status(&ok(repo.status(), "status")).unwrap();
    assert!(status.files.iter().all(|f| f.directory), "the revert is committed: {status:?}");
    let history = model::history(&ok(repo.history(&status.branch_name, 10), "history"));
    assert_eq!(history[0].message, "Revert two");

    // Changing the same line again and reverting "two" a second time conflicts: nothing changes.
    let three = commit(&repo, "one\nthree\n", "three");
    let error = repo.revert_revision(&two, "Revert two again").expect_err("a conflict");
    assert!(error.starts_with("conflicts:"), "{error}");
    let status = model::status(&ok(repo.scan_status(), "status")).unwrap();
    assert_eq!(status.revision, three, "the branch did not move");
    assert!(status.files.iter().all(|f| f.directory), "no files left changed: {status:?}");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\nthree\n");

    // A working copy with changes is refused.
    std::fs::write(dir.join("a.txt"), "dirty\n").unwrap();
    assert!(repo.revert_revision(&three, "Revert three").is_err());
}

#[test]
fn pick_brings_a_revision_over_or_changes_nothing_on_a_conflict() {
    let Some(server) = server() else {
        eprintln!("skipped: TOME_TEST_SERVER is not set");
        return;
    };
    let dir = temp_dir("pick");
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis();
    let mut repo = Repository::open(dir.to_string_lossy().to_string());
    repo.identity = "tome-tester".into();
    ok(repo.create(&format!("{server}/tome-pick-{stamp}")), "create");
    let commit = |repo: &Repository, file: &str, text: &str, message: &str| -> String {
        std::fs::write(dir.join(file), text).unwrap();
        ok(repo.scan_status(), "scan");
        ok(repo.stage(&[file.to_string()]), "stage");
        ok(repo.commit(message), "commit");
        model::status(&ok(repo.status(), "status")).unwrap().revision
    };
    commit(&repo, "a.txt", "one\n", "one");
    let main = model::status(&ok(repo.status(), "status")).unwrap().branch_name;
    ok(repo.create_branch("side"), "branch");
    ok(repo.switch_branch("side"), "switch side");
    let b = commit(&repo, "b.txt", "bee\n", "add b");
    let clash = commit(&repo, "a.txt", "one\nside\n", "side a");
    ok(repo.switch_branch(&main), "switch main");
    let start = commit(&repo, "a.txt", "one\nmain\n", "main a");

    // A clean pick lands as a new revision with the file.
    assert_eq!(repo.pick_revision(&b, "add b"), Ok(true));
    assert_eq!(std::fs::read_to_string(dir.join("b.txt")).unwrap(), "bee\n");
    let status = model::status(&ok(repo.status(), "status")).unwrap();
    assert_ne!(status.revision, start);
    let head = status.revision;

    // Picking it again changes nothing.
    assert_eq!(repo.pick_revision(&b, "add b again"), Ok(false));
    assert_eq!(model::status(&ok(repo.status(), "status")).unwrap().revision, head);

    // A conflicting pick is dropped: the branch and files are as they were.
    let error = repo.pick_revision(&clash, "side a").expect_err("a conflict");
    assert!(error.starts_with("conflicts:"), "{error}");
    let status = model::status(&ok(repo.scan_status(), "status")).unwrap();
    assert_eq!(status.revision, head, "the branch did not move");
    assert!(status.files.iter().all(|f| f.directory), "no files left changed: {status:?}");
    assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\nmain\n");
    for side in ["~base", "~mine", "~theirs"] {
        assert!(!dir.join(format!("a.txt{side}")).exists(), "a.txt{side} left behind");
    }
}
