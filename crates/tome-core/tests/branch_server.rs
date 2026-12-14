//! Branches and merges on a real Lore server: create, switch (refused with local edits), a clean
//! merge, a conflicting merge settled file by file (mine, theirs, edited by hand), aborting a
//! merge, and the merge revision a commit makes. Opt-in like `server.rs` (never the team server).

use std::path::PathBuf;

use tome_core::{CallResult, Repository, Resolution, model};

fn server() -> Option<String> {
    let server = std::env::var("TOME_TEST_SERVER").ok().filter(|s| !s.is_empty())?;
    assert!(!server.contains(":41337"), "TOME_TEST_SERVER {server} looks like the team server");
    Some(server)
}

fn ok(result: CallResult, what: &str) -> CallResult {
    assert!(result.ok(), "{what} failed: status {} {}", result.status, result.error);
    result
}

struct Work {
    dir: PathBuf,
    repo: Repository,
}

impl Work {
    fn new(server: &str, name: &str) -> Self {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("tome-branch-{name}-{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let mut repo = Repository::open(dir.to_string_lossy().to_string());
        repo.identity = "tome-tester".into();
        ok(repo.create(&format!("{server}/branch-{name}-{stamp}")), "create");
        Work { dir, repo }
    }

    fn write(&self, file: &str, body: &[u8]) {
        std::fs::write(self.dir.join(file), body).unwrap();
    }

    fn read(&self, file: &str) -> Vec<u8> {
        std::fs::read(self.dir.join(file)).unwrap()
    }

    fn commit(&self, files: &[(&str, &[u8])], message: &str) {
        for (file, body) in files {
            self.write(file, body);
        }
        ok(self.repo.scan_status(), "scan");
        ok(self.repo.stage(&files.iter().map(|(f, _)| f.to_string()).collect::<Vec<_>>()), "stage");
        ok(self.repo.commit(message), message);
    }

    fn status(&self) -> model::Status {
        model::status(&ok(self.repo.scan_status(), "status")).unwrap()
    }

    fn file(&self, path: &str) -> model::ChangedFile {
        self.status().files.into_iter().find(|f| f.path == path).unwrap_or_else(|| panic!("{path} not in status"))
    }

    /// main: a.txt, b.bin; branch f changes both, main changes both differently.
    fn diverged(server: &str, name: &str) -> Self {
        let w = Work::new(server, name);
        w.commit(&[("a.txt", b"one\ntwo\nthree\n"), ("b.bin", &[0, 1, 2, 0]), ("c.txt", b"same\n")], "B");
        ok(w.repo.create_branch("f"), "create f");
        ok(w.repo.switch_branch("f"), "switch f");
        w.commit(&[("a.txt", b"one\nTWO-f\nthree\n"), ("b.bin", &[0, 9, 9, 0]), ("d.txt", b"new on f\n")], "F1");
        ok(w.repo.switch_branch("main"), "switch main");
        w.commit(&[("a.txt", b"one\nTWO-main\nthree\n"), ("b.bin", &[0, 7, 7, 0])], "M1");
        w
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.dir).ok();
    }
}

#[test]
fn branches_switching_and_merges() {
    let Some(server) = server() else {
        eprintln!("skipped: TOME_TEST_SERVER is not set");
        return;
    };

    // Switching with an uncommitted edit is refused and leaves everything as it was.
    let w = Work::diverged(&server, "switch");
    w.write("a.txt", b"local edit\n");
    ok(w.repo.scan_status(), "scan");
    let refused = w.repo.switch_branch("f");
    assert!(!refused.ok());
    assert!(refused.error.contains("Local modifications"), "{}", refused.error);
    assert_eq!(w.status().branch_name, "main");
    assert_eq!(w.read("a.txt"), b"local edit\n");
    // A new branch starts at the current revision.
    w.write("a.txt", b"one\nTWO-main\nthree\n");
    ok(w.repo.create_branch("g"), "create g");
    // 만들기만 하면 현재 브랜치는 그대로다(Lore가 바꾼 것을 되돌림, 로컬 수정도 남는다).
    assert_eq!(w.status().branch_name, "main", "creating a branch does not switch to it");
    assert_eq!(w.read("a.txt"), b"one\nTWO-main\nthree\n");
    ok(w.repo.switch_branch("g"), "switch g");
    assert_eq!(w.status().branch_name, "g");
    assert_eq!(w.read("a.txt"), b"one\nTWO-main\nthree\n");

    // A merge without conflicts commits on its own (two parents).
    let w = Work::new(&server, "clean");
    w.commit(&[("a.txt", b"a\n")], "B");
    ok(w.repo.create_branch("f"), "create f");
    ok(w.repo.switch_branch("f"), "switch f");
    w.commit(&[("f.txt", b"f\n")], "F1");
    ok(w.repo.switch_branch("main"), "switch main");
    w.commit(&[("m.txt", b"m\n")], "M1");
    ok(w.repo.merge_branch("f", "merge f"), "clean merge");
    let status = w.status();
    assert!(status.merging.is_empty(), "{status:?}");
    assert_eq!(w.read("f.txt"), b"f\n");
    let top = &model::history(&ok(w.repo.history("", 1), "history"))[0];
    assert_eq!((top.message.as_str(), top.parents.len()), ("merge f", 2));

    // Conflicts: the merge stops with both files unresolved; text gets conflict markers.
    let w = Work::diverged(&server, "conflict");
    let merge = ok(w.repo.merge_branch("f", "merge f"), "merge with conflicts");
    let status = w.status();
    assert!(!status.merging.is_empty(), "a merge is in progress: {status:?}");
    let _ = merge;
    for path in ["a.txt", "b.bin"] {
        let file = w.file(path);
        assert!(file.conflict && file.unresolved && file.resolution.is_empty(), "{file:?}");
    }
    let marked = String::from_utf8(w.read("a.txt")).unwrap();
    assert!(marked.contains("<<<<<<<") && marked.contains("TWO-main") && marked.contains("TWO-f"), "{marked}");
    // The file only f added came in without a conflict.
    assert_eq!(w.read("d.txt"), b"new on f\n");

    // Settle: a.txt by hand, b.bin with theirs.
    w.write("a.txt", b"one\nTWO-both\nthree\n");
    ok(w.repo.merge_resolve(&["a.txt".into()], Resolution::Edited), "resolve edited");
    ok(w.repo.merge_resolve(&["b.bin".into()], Resolution::Theirs), "resolve theirs");
    assert_eq!((w.file("a.txt").unresolved, w.file("a.txt").resolution.as_str()), (false, "edited"));
    assert_eq!((w.file("b.bin").unresolved, w.file("b.bin").resolution.as_str()), (false, "theirs"));
    assert_eq!(w.read("b.bin"), [0, 9, 9, 0]);
    // Unresolve and settle again with mine.
    ok(w.repo.merge_unresolve(&["b.bin".into()]), "unresolve");
    assert!(w.file("b.bin").unresolved);
    ok(w.repo.merge_resolve(&["b.bin".into()], Resolution::Mine), "resolve mine");
    assert_eq!(w.file("b.bin").resolution, "mine");
    assert_eq!(w.read("b.bin"), [0, 7, 7, 0]);
    // The commit finishes the merge.
    ok(w.repo.commit("merge f, settled"), "commit merge");
    assert!(w.status().merging.is_empty());
    let top = &model::history(&ok(w.repo.history("", 1), "history"))[0];
    assert_eq!((top.message.as_str(), top.parents.len()), ("merge f, settled", 2));
    assert_eq!(w.read("a.txt"), b"one\nTWO-both\nthree\n");

    // Abort: everything goes back to the branch as it was.
    let w = Work::diverged(&server, "abort");
    ok(w.repo.merge_branch("f", "merge f"), "merge with conflicts");
    assert!(!w.status().merging.is_empty());
    ok(w.repo.merge_abort(), "abort");
    let status = w.status();
    assert!(status.merging.is_empty(), "{status:?}");
    assert!(status.files.iter().all(|f| f.directory), "no changed files left: {:?}", status.files);
    assert_eq!(w.read("a.txt"), b"one\nTWO-main\nthree\n");
    assert!(!w.dir.join("d.txt").exists(), "files the merge brought are gone");
}


/// A dry-run merge lists what would come in and what would conflict, and changes nothing.
#[test]
fn merge_preview_reports_without_changing_anything() {
    let Some(server) = server() else { return };
    let w = Work::diverged(&server, "preview");
    let preview = model::merge_preview(&ok(w.repo.merge_preview("f"), "preview"));
    assert_eq!(preview.conflicts, 2, "{preview:?}");
    let rows: Vec<_> = preview.files.iter().map(|f| (f.path.as_str(), f.action.as_str(), f.conflict)).collect();
    assert_eq!(rows, [("a.txt", "change", true), ("b.bin", "change", true), ("d.txt", "add", false)]);
    let status = w.status();
    assert!(status.merging.is_empty(), "no merge started: {status:?}");
    assert!(status.files.iter().all(|f| f.directory), "nothing written: {:?}", status.files);
    assert!(!w.dir.join("d.txt").exists());
    assert_eq!(w.read("a.txt"), b"one\nTWO-main\nthree\n");
}

/// 보관한 브랜치를 같은 id로 되살리면 원래 이름·마지막 리비전으로 돌아오고 작업본은 원래 브랜치에
/// 남는다. 같은 이름의 활성 브랜치가 있으면 거부한다.
#[test]
fn archived_branch_is_restored_with_its_id_and_history() {
    let Some(server) = server() else { return };
    let w = Work::new(&server, "restore");
    w.commit(&[("a.txt", b"a\n")], "B");
    ok(w.repo.push("main"), "push main");
    ok(w.repo.create_branch("f"), "create f");
    ok(w.repo.switch_branch("f"), "switch f");
    w.commit(&[("f.txt", b"f\n")], "F1");
    ok(w.repo.push("f"), "push f");
    let f = model::branches(&ok(w.repo.branches(), "branches")).into_iter().find(|b| b.name == "f").unwrap();
    let latest = model::history(&ok(w.repo.history("f", 1), "history f"))[0].id.clone();
    ok(w.repo.switch_branch("main"), "switch main");
    ok(w.repo.archive_branch("f"), "archive f");
    assert!(model::branches(&ok(w.repo.branches(), "branches")).iter().all(|b| b.name != "f" || b.archived));

    w.repo.restore_branch(&f.id, "f", &latest).expect("restore f");
    assert_eq!(w.status().branch_name, "main", "the working copy stays on its branch");
    let restored: Vec<_> = model::branches(&ok(w.repo.branches(), "branches")).into_iter().filter(|b| b.name == "f").collect();
    assert!(!restored.is_empty() && restored.iter().all(|b| b.id == f.id && !b.archived), "{restored:?}");
    assert_eq!(model::history(&ok(w.repo.history("f", 1), "history f"))[0].id, latest);
    ok(w.repo.switch_branch("f"), "switch to the restored branch");
    assert_eq!(w.read("f.txt"), b"f\n");

    // 마지막 리비전을 넘기지 않으면 `branch latest list --branch <id>`로 구해 복원한다.
    ok(w.repo.switch_branch("main"), "switch main");
    ok(w.repo.archive_branch("f"), "archive f again");
    assert_eq!(w.repo.restore_branch(&f.id, "f", "").expect("restore f without a revision"), latest);
    assert_eq!(w.status().branch_name, "main");
    assert_eq!(model::history(&ok(w.repo.history("f", 1), "history f"))[0].id, latest);

    // 같은 이름의 새 브랜치가 생긴 뒤에는 되살리지 않는다.
    ok(w.repo.archive_branch("f"), "archive f a third time");
    ok(w.repo.create_branch("f"), "a new f");
    ok(w.repo.switch_branch("main"), "switch main");
    let refused = w.repo.restore_branch(&f.id, "f", &latest).unwrap_err();
    assert!(refused.contains("already exists"), "{refused}");
}

/// Lore 0.15's `unmergeable` repository metadata: TOME reads the declared types and marks the
/// merge preview's files of those types.
#[test]
fn unmergeable_types_mark_the_merge_preview() {
    let Some(server) = server() else { return };
    let w = Work::diverged(&server, "unmergeable");
    assert!(w.repo.unmergeable_types().is_empty(), "nothing declared yet");
    ok(w.repo.set_repository_metadata("unmergeable", "bin, .UASSET"), "declare unmergeable");
    assert_eq!(w.repo.unmergeable_types(), ["bin", "uasset"]);
    let mut preview = model::merge_preview(&ok(w.repo.merge_preview("f"), "preview"));
    preview.mark_unmergeable(w.repo.unmergeable_types());
    let marked: Vec<_> = preview.files.iter().filter(|f| f.unmergeable).map(|f| f.path.as_str()).collect();
    assert_eq!(marked, ["b.bin"], "{preview:?}");
}

/// Syncing to a revision (Lore 0.15): an older one of this branch keeps the branch; another
/// branch's revision moves the working copy onto that branch; the latest brings it back.
#[test]
fn sync_to_any_revision() {
    let Some(server) = server() else { return };
    let w = Work::diverged(&server, "syncto");
    let main_hist = model::history(&ok(w.repo.history("main", 5), "history main"));
    let f_latest = model::history(&ok(w.repo.history("f", 1), "history f"))[0].id.clone();

    ok(w.repo.sync_to(&main_hist[1].id, false), "sync to an older revision");
    let s = w.status();
    assert_eq!((s.branch_name.as_str(), s.revision.as_str()), ("main", main_hist[1].id.as_str()));
    assert_eq!(w.read("a.txt"), b"one\ntwo\nthree\n");

    ok(w.repo.sync_to(&f_latest, false), "sync to f's revision");
    let s = w.status();
    assert_eq!((s.branch_name.as_str(), s.revision.as_str()), ("f", f_latest.as_str()));
    assert!(w.dir.join("d.txt").exists());

    ok(w.repo.sync_to(&main_hist[0].id, false), "sync back to main's latest");
    let s = w.status();
    assert_eq!((s.branch_name.as_str(), s.revision.as_str()), ("main", main_hist[0].id.as_str()));
}

/// The repository tree lists what a View leaves out of the working copy, and adding a folder
/// back to the View brings its files in.
#[test]
fn outside_view_lists_and_add_to_view_restores() {
    let Some(server) = server() else { return };
    let w = Work::new(&server, "outsideview");
    for d in ["Content/Sub", "Source"] {
        std::fs::create_dir_all(w.dir.join(d)).unwrap();
    }
    w.commit(&[("Content/A.uasset", b"a"), ("Content/Sub/B.uasset", b"bb"), ("Source/X.cpp", b"x"), ("top.txt", b"t")], "B");
    ok(w.repo.push("main"), "push");
    w.repo.apply_view(&["/Content/".to_string()]).expect("narrow the view");
    assert!(!w.dir.join("Content/A.uasset").exists());

    let root = w.repo.outside_view("").expect("outside at the root");
    assert_eq!(root.iter().map(|e| (e.path.as_str(), e.folder)).collect::<Vec<_>>(), [("Content", true)]);
    let content = w.repo.outside_view("Content").expect("outside in Content");
    assert_eq!(content.iter().map(|e| (e.path.as_str(), e.folder, e.size)).collect::<Vec<_>>(), [("Content/Sub", true, 0), ("Content/A.uasset", false, 1)]);

    let lines = tome_core::view_with(&w.repo.view(), "Content/Sub", true);
    w.repo.apply_view(&lines).expect("add Content/Sub to the view");
    assert_eq!(w.read("Content/Sub/B.uasset"), b"bb");
    assert!(!w.dir.join("Content/A.uasset").exists(), "the rest stays out");
    assert_eq!(w.repo.outside_view("Content").unwrap().iter().map(|e| e.path.as_str()).collect::<Vec<_>>(), ["Content/A.uasset"]);
}

/// Views saved on the server: listed by name with their lines, replaced by saving again.
#[test]
fn server_views_round_trip() {
    let Some(server) = server() else { return };
    let w = Work::new(&server, "serverviews");
    w.commit(&[("a.txt", b"a")], "B");
    ok(w.repo.push("main"), "push");
    assert!(w.repo.server_views().unwrap().is_empty());
    let art = vec!["/Source/".to_string(), "/Config/".to_string()];
    ok(w.repo.save_server_view("Art only", &art), "save Art only");
    ok(w.repo.save_server_view("code", &["/Content/".to_string()]), "save code");
    assert_eq!(w.repo.server_views().unwrap(), [("Art only".to_string(), art.clone()), ("code".to_string(), vec!["/Content/".to_string()])]);
    ok(w.repo.save_server_view("code", &[]), "replace code with everything");
    assert_eq!(w.repo.server_views().unwrap()[1], ("code".to_string(), vec![]));
}

/// With the server gone, the branch explorer and the graph still show what the working copy has,
/// and say why the server's branches are missing.
#[test]
fn server_down_keeps_local_branches() {
    let Some(server) = server() else { return };
    let w = Work::diverged(&server, "down");
    let up = w.repo.branch_explorer(false).unwrap();
    assert_eq!((up.lanes.len(), up.remote_error.as_str()), (2, ""));

    // Point the working copy at a port nobody listens on.
    let config = w.dir.join(".lore/config.toml");
    let text = std::fs::read_to_string(&config).unwrap();
    let dead = text.replace(&server, "lore://127.0.0.1:9");
    assert_ne!(dead, text, "remote_url not found in {text}");
    std::fs::write(&config, dead).unwrap();

    let started = std::time::Instant::now();
    let explorer = w.repo.branch_explorer(false).unwrap();
    println!("explorer {:?}: {} / {:?}", started.elapsed(), explorer.remote_error, explorer.incomplete);
    assert!(!explorer.remote_error.is_empty());
    let mut names: Vec<_> = explorer.lanes.iter().map(|l| l.branch.name.as_str()).collect();
    names.sort();
    assert_eq!(names, ["f", "main"]);
    assert_eq!(explorer.nodes.len(), up.nodes.len());

    let started = std::time::Instant::now();
    let graph = w.repo.graph(100).unwrap();
    println!("graph {:?}: {}", started.elapsed(), graph.remote_error);
    assert!(!graph.remote_error.is_empty());
    assert_eq!(graph.rows.len(), 3);

    // Callers that must know the server's branches still get the failure.
    assert!(!w.repo.branches().ok());
}
