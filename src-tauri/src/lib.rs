//! The TOME window. Commands run Lore calls on a blocking thread and return the UI models.

mod open_file;
mod updater;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};
use tome_core::model::{self, Branch, Lock, RemoteRepository, Revision, Status};
use tome_core::view::ViewChange;
use tome_core::tools::{self, Selection, Tool};
use tome_core::{CallResult, CancelToken, Repository, Resolution, restack};

/// A repository opened in the window: its working copy, branches and history.
#[derive(Serialize)]
struct Overview {
    status: Status,
    branches: Vec<Branch>,
    history: Vec<Revision>,
    /// The Lore command line for what was just done (shown in the status bar).
    commands: Vec<String>,
}

/// The result of a command with the Lore command lines that do the same.
#[derive(Serialize)]
struct Done<T> {
    value: T,
    commands: Vec<String>,
}

/// The identity from the settings, sent with every Lore call (set when settings are read or saved).
static IDENTITY: std::sync::RwLock<String> = std::sync::RwLock::new(String::new());

fn identity() -> String {
    IDENTITY.read().map(|i| i.clone()).unwrap_or_default()
}

fn repository(path: &str, offline: bool) -> Repository {
    let mut repository = Repository::open(path);
    repository.offline = offline;
    repository.identity = identity();
    repository
}

fn checked(result: CallResult) -> Result<CallResult, String> {
    if result.ok() { Ok(result) } else { Err(result.error) }
}

/// Quotes a command-line argument when it needs it.
fn arg(text: &str) -> String {
    if !text.is_empty() && text.chars().all(|c| c.is_alphanumeric() || "/._-".contains(c)) {
        text.to_string()
    } else {
        format!("\"{}\"", text.replace('"', "\\\""))
    }
}

fn args(paths: &[String]) -> String {
    paths.iter().map(|p| arg(p)).collect::<Vec<_>>().join(" ")
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|error| error.to_string())?
}

fn open(path: String, offline: bool, length: u32) -> Result<Overview, String> {
    let repository = repository(&path, offline);
    let status_result = repository.status();
    let status = model::status(&status_result).ok_or_else(|| {
        if status_result.explained() { status_result.error.clone() } else { format!("not a Lore working copy: {path}") }
    })?;
    let branches = model::branches(&repository.branches());
    let history = model::history(&repository.history(&status.branch_name, length));
    let flag = if offline { " --offline" } else { "" };
    Ok(Overview {
        commands: vec![
            format!("lore status{flag}"),
            format!("lore branch list{flag}"),
            format!("lore history {length} --branch {}{flag}", status.branch_name),
        ],
        status,
        branches,
        history,
    })
}

fn scanned_status(repository: &Repository) -> Result<Status, String> {
    model::status(&checked(repository.scan_status())?).ok_or_else(|| "status returned nothing".to_string())
}

#[tauri::command]
async fn open_repository(path: String, offline: bool) -> Result<Overview, String> {
    blocking(move || open(path, offline, 200)).await
}

#[tauri::command]
async fn branch_history(path: String, branch: String, offline: bool) -> Result<Vec<Revision>, String> {
    blocking(move || Ok(model::history(&checked(repository(&path, offline).history(&branch, 200))?))).await
}

/// The working copy after a scan, so new and edited files show up.
#[tauri::command]
async fn working_status(path: String, offline: bool, quiet: Option<bool>) -> Result<Done<Status>, String> {
    blocking(move || {
        let flag = if offline { " --offline" } else { "" };
        // A quiet (background) refresh skips its turn rather than waiting behind another program.
        let mut repo = repository(&path, offline);
        repo.no_block = quiet.unwrap_or(false);
        let flag = if repo.no_block { format!("{flag} --no-block") } else { flag.to_string() };
        Ok(Done { value: scanned_status(&repo)?, commands: vec![format!("lore status --scan{flag}")] })
    })
    .await
}

/// Stages (`stage` true) or unstages `paths`, then returns the new status.
#[tauri::command]
async fn stage_files(path: String, paths: Vec<String>, stage: bool) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        checked(if stage { repository.stage(&paths) } else { repository.unstage(&paths) })?;
        let verb = if stage { "stage" } else { "unstage" };
        Ok(Done { value: scanned_status(&repository)?, commands: vec![format!("lore {verb} {}", args(&paths))] })
    })
    .await
}

/// Puts `paths` back as the current revision has them (local edits are lost), so a sync or
/// branch switch that local changes blocked can run (Lore Desktop 0.15.1's reset option).
#[tauri::command]
async fn reset_local_changes(path: String, paths: Vec<String>) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        if !paths.is_empty() {
            checked(repository.reset_files(&paths)).map_err(explain)?;
        }
        Ok(Done { value: scanned_status(&repository)?, commands: vec![format!("lore file reset {}", args(&paths))] })
    })
    .await
}

/// Commits the staged files, and pushes the branch when `push` is set.
#[tauri::command]
async fn commit(path: String, message: String, push: bool) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, !push);
        checked(repository.commit(&message))?;
        let mut commands = vec![format!("lore commit {}", arg(&message))];
        if push {
            let branch = scanned_status(&repository)?.branch_name;
            checked(repository.push(&branch))?;
            commands.push("lore push".into());
        }
        Ok(Done { value: scanned_status(&repository)?, commands })
    })
    .await
}

/// Undoes a revision with a new revision (not pushed). A conflict changes nothing and comes back
/// as `conflicts:<path>\n<path>…`.
#[tauri::command]
async fn revert_revision(path: String, revision: String, message: String) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        repository.revert_revision(&revision, &message)?;
        Ok(Done { value: scanned_status(&repository)?, commands: vec![format!("lore revision revert {} -m {}", arg(&revision), arg(&message))] })
    })
    .await
}

/// Brings another branch's revision over as a new revision on the current one (not pushed).
/// False when it changed nothing; a conflict changes nothing and comes back as
/// `conflicts:<path>\n<path>…`.
#[tauri::command]
async fn pick_revision(path: String, revision: String, message: String) -> Result<Done<(bool, Status)>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        let made = repository.pick_revision(&revision, &message)?;
        Ok(Done { value: (made, scanned_status(&repository)?), commands: vec![format!("lore revision cherry-pick {} -m {}", arg(&revision), arg(&message))] })
    })
    .await
}

/// Brings the working copy to `revision` of any branch (Lore moves it onto that revision's
/// branch). Local changes are kept; a conflicting one stops the sync.
#[tauri::command]
async fn sync_to_revision(path: String, revision: String, offline: bool) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, offline);
        checked(repository.sync_to(&revision, false)).map_err(explain)?;
        Ok(Done { value: scanned_status(&repository)?, commands: vec![format!("lore sync {}", arg(&revision))] })
    })
    .await
}

/// The direct children of `folder` that the current revision holds but the working copy does
/// not (what the View leaves out).
#[tauri::command]
async fn outside_view(path: String, folder: String) -> Result<Vec<model::TreeEntry>, String> {
    blocking(move || repository(&path, true).outside_view(&folder).map_err(explain)).await
}

/// Adds `file` (a folder with `folder`) to the View and brings its files in from the server.
#[tauri::command]
async fn add_to_view(path: String, file: String, folder: bool) -> Result<Done<ViewChange>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        let lines = tome_core::view_with(&repository.view(), &file, folder);
        let change = repository.apply_view(&lines).map_err(explain)?;
        Ok(Done { value: change, commands: vec!["edit .lore/view".to_string(), "lore sync --view .lore/view".to_string()] })
    })
    .await
}

/// Views saved on the server for this repository, by name.
#[tauri::command]
async fn server_views(path: String) -> Result<Vec<(String, Vec<String>)>, String> {
    blocking(move || repository(&path, false).server_views().map_err(explain)).await
}

/// Saves `lines` on the server as the View `name`.
#[tauri::command]
async fn save_server_view(path: String, name: String, lines: Vec<String>) -> Result<Done<()>, String> {
    blocking(move || {
        checked(repository(&path, false).save_server_view(&name, &lines)).map_err(explain)?;
        Ok(Done { value: (), commands: vec![format!("lore repository metadata set {}{} …", tome_core::SERVER_VIEW_PREFIX, arg(&name))] })
    })
    .await
}

/// Every lock on `branch` (asks the server).
#[tauri::command]
async fn lock_board(path: String, branch: String) -> Result<Done<Vec<Lock>>, String> {
    blocking(move || {
        let locks = model::locks(&checked(repository(&path, false).locks(&branch))?);
        Ok(Done { value: locks, commands: vec![format!("lore lock query --branch {}", arg(&branch))] })
    })
    .await
}

/// Locks (`lock` true) or releases `paths`, then returns the board.
#[tauri::command]
async fn lock_files(path: String, branch: String, paths: Vec<String>, lock: bool) -> Result<Done<Vec<Lock>>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        checked(if lock { repository.lock(&branch, &paths) } else { repository.unlock(&branch, &paths) })?;
        let locks = model::locks(&checked(repository.locks(&branch))?);
        let verb = if lock { "acquire" } else { "release" };
        Ok(Done { value: locks, commands: vec![format!("lore lock {verb} {}", args(&paths))] })
    })
    .await
}

#[tauri::command]
async fn read_view(path: String) -> Result<Vec<String>, String> {
    blocking(move || Ok(Repository::open(path).view())).await
}

/// Adds a working-copy file to `.loreignore`; `false` when it was listed already.
#[tauri::command]
async fn add_to_ignore(path: String, file: String) -> Result<Done<bool>, String> {
    blocking(move || {
        let added = Repository::open(path).add_to_ignore(&file).map_err(|e| e.to_string())?;
        Ok(Done { value: added, commands: vec!["edit .loreignore".to_string()] })
    })
    .await
}

/// Opens a working-copy file in its default program (files that would run are refused).
#[tauri::command]
async fn open_file(path: String, file: String) -> Result<(), String> {
    blocking(move || open_file::open(std::path::Path::new(&path), &file)).await
}

/// Opens a working-copy file in a program the user picks (`app`: the one picked, macOS only).
#[tauri::command]
async fn open_file_with(path: String, file: String, app: String) -> Result<(), String> {
    blocking(move || open_file::open_with(std::path::Path::new(&path), &file, &app)).await
}

/// Shows a working-copy file in Explorer (Finder on macOS) with the file selected; a file that
/// is gone opens its folder instead.
#[tauri::command]
fn reveal_file(path: String, file: String) -> Result<(), String> {
    let root = std::path::Path::new(&path);
    if file.split(['/', '\\']).any(|p| p == "..") {
        return Err("not a path inside the working copy".into());
    }
    let mut target = root.join(file.trim_start_matches('/'));
    while !target.exists() && target != root {
        if !target.pop() { break; }
    }
    let selected = target.is_file();
    #[cfg(target_os = "windows")]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let shown = target.to_string_lossy().replace('/', "\\");
        let mut c = std::process::Command::new("explorer.exe");
        if selected { c.raw_arg(format!("/select,\"{shown}\"")); } else { c.arg(shown); }
        c
    };
    #[cfg(target_os = "macos")]
    let mut command = { let mut c = std::process::Command::new("open"); if selected { c.arg("-R"); } c.arg(&target); c };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(if selected { target.parent().unwrap_or(root) } else { &target });
        c
    };
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Writes `.lore/view` and makes the working files match it.
#[tauri::command]
async fn apply_view(path: String, lines: Vec<String>) -> Result<Done<ViewChange>, String> {
    blocking(move || {
        let change = repository(&path, true).apply_view(&lines)?;
        let mut commands = vec!["edit .lore/view".to_string()];
        if !change.restored.is_empty() {
            commands.push(format!("lore reset {}", args(&change.restored)));
        }
        Ok(Done { value: change, commands })
    })
    .await
}

/// Long operations running in worker processes, by job id.
#[derive(Default)]
struct Jobs {
    next: std::sync::atomic::AtomicU64,
    running: std::sync::Mutex<std::collections::HashMap<u64, RunningJob>>,
}

struct RunningJob {
    child: std::process::Child,
    /// A clone's target folder: removed when the clone is cancelled (it was empty before).
    clone_path: Option<String>,
    cancelled: bool,
}

/// What the window hears about a job (`lore-job` events).
#[derive(Serialize, Clone)]
struct JobEvent {
    id: u64,
    progress: Option<tome_core::ops::Progress>,
    /// Set once at the end: (status, error).
    done: Option<(i32, String)>,
    cancelled: bool,
}

/// Starts a clone, sync or push in a worker process and returns its id; progress and the end
/// arrive as `lore-job` events.
#[tauri::command]
fn start_job(app: tauri::AppHandle, op: tome_core::ops::Op) -> Result<u64, String> {
    use std::io::BufRead;
    let clone_path = match &op {
        tome_core::ops::Op::Clone { path, .. } => {
            if std::fs::read_dir(path).is_ok_and(|mut entries| entries.next().is_some()) {
                return Err(format!("Folder is not empty: {path}"));
            }
            Some(path.clone())
        }
        _ => None,
    };
    let job = tome_core::ops::Job { op, identity: identity() };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut child = std::process::Command::new(exe)
        .arg("--lore-worker")
        .arg(serde_json::to_string(&job).map_err(|e| e.to_string())?)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start job process: {e}"))?;
    let stdout = child.stdout.take().ok_or("no worker output")?;
    let jobs = app.state::<Jobs>();
    let id = jobs.next.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    jobs.running.lock().unwrap().insert(id, RunningJob { child, clone_path, cancelled: false });
    std::thread::spawn(move || {
        let mut done = None;
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            match serde_json::from_str::<tome_core::ops::Line>(&line) {
                Ok(tome_core::ops::Line::Progress(progress)) => {
                    let _ = app.emit("lore-job", JobEvent { id, progress: Some(progress), done: None, cancelled: false });
                }
                Ok(tome_core::ops::Line::Done { status, error }) => done = Some((status, error)),
                Err(_) => {}
            }
        }
        let finished = app.state::<Jobs>().running.lock().unwrap().remove(&id);
        let cancelled = finished.as_ref().is_some_and(|j| j.cancelled);
        if let Some(mut job) = finished {
            let _ = job.child.wait();
            if cancelled && let Some(path) = job.clone_path {
                // The clone had an empty or new folder to itself; a cancelled one is thrown away.
                let _ = std::fs::remove_dir_all(path);
            }
        }
        let done = done.unwrap_or((-2, if cancelled { "Cancelled".into() } else { "Job process ended without a result".into() }));
        let _ = app.emit("lore-job", JobEvent { id, progress: None, done: Some(done), cancelled });
    });
    Ok(id)
}

/// Ends a running job's worker process (Lore picks up from what it stored on the next run).
#[tauri::command]
fn cancel_job(app: tauri::AppHandle, id: u64) -> Result<(), String> {
    let jobs = app.state::<Jobs>();
    let mut running = jobs.running.lock().unwrap();
    let job = running.get_mut(&id).ok_or("Job already finished")?;
    job.cancelled = true;
    job.child.kill().map_err(|e| e.to_string())
}

/// The notification subscription of the open working copy (one at a time).
#[derive(Default)]
struct Watch(std::sync::Mutex<Option<tome_core::notify::Subscription>>);

/// Subscribes to the server's notifications for the working copy at `path`; each one is sent
/// to the window as a `lore-notification` event. Replaces the previous subscription.
#[tauri::command]
async fn watch_repository(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let previous = app.state::<Watch>().0.lock().unwrap().take();
    blocking(move || {
        drop(previous);
        let sender = app.clone();
        let subscription = repository(&path, false).subscribe(move |notification| {
            let _ = sender.emit("lore-notification", notification);
        })?;
        *app.state::<Watch>().0.lock().unwrap() = Some(subscription);
        Ok(())
    })
    .await
}

/// What a working-copy delete or move did, or would do with `dry_run` (Lore 0.13).
#[derive(Serialize)]
struct InstanceReport {
    /// The instance lives on a SWFS mount, which is unmounted first.
    is_swfs: bool,
    /// Delete phases in order: `deregistering`, `unmounting`, `deleting_files`.
    phases: Vec<String>,
    /// The working copy's path after the call (the target of a move).
    path: String,
}

fn delete_phase(value: &serde_json::Value) -> String {
    match value.as_u64() {
        Some(0) => "unmounting".into(),
        Some(1) => "deregistering".into(),
        Some(2) => "deleting_files".into(),
        _ => value.as_str().unwrap_or_default().to_lowercase().replace("files", "_files").replace("__", "_"),
    }
}

fn instance_report(result: &CallResult, begin: &str, path: String) -> InstanceReport {
    InstanceReport {
        is_swfs: result.data(begin).any(|d| d["isSwfs"].as_u64().is_some_and(|n| n != 0) || d["isSwfs"].as_bool() == Some(true)),
        phases: result.data("repositoryInstanceDeleteProgress").map(|d| delete_phase(&d["phase"])).collect(),
        path,
    }
}

/// Stops what the app holds on the working copy before it is moved or deleted.
fn release_repository(app: &tauri::AppHandle) {
    drop(app.state::<Watch>().0.lock().unwrap().take());
}

/// Deletes the working copy at `path` (its local files and registration). `dry_run` only reports.
#[tauri::command]
async fn instance_delete(app: tauri::AppHandle, path: String, dry_run: bool) -> Result<InstanceReport, String> {
    if !dry_run { release_repository(&app); }
    blocking(move || {
        let result = checked(repository(&path, true).instance_delete(dry_run))?;
        Ok(instance_report(&result, "repositoryInstanceDeleteBegin", path))
    }).await
}

/// Moves the working copy at `path` to `target`, which must not exist. `dry_run` only checks.
#[tauri::command]
async fn instance_move(app: tauri::AppHandle, path: String, target: String, dry_run: bool) -> Result<InstanceReport, String> {
    let target = target.trim().to_string();
    if target.is_empty() { return Err("Target path is empty".into()); }
    if !dry_run { release_repository(&app); }
    blocking(move || {
        let result = checked(repository(&path, true).instance_move(&target, dry_run))?;
        Ok(instance_report(&result, "repositoryInstanceMoveBegin", target))
    }).await
}

/// The working copy and its branches after a branch command.
#[derive(Serialize)]
struct BranchState {
    status: Status,
    branches: Vec<Branch>,
}

fn branch_state(repository: &Repository) -> Result<BranchState, String> {
    Ok(BranchState { status: scanned_status(repository)?, branches: model::branches(&checked(repository.branches())?) })
}

/// Lore's refusal to switch over local edits, in words that say what to do.
fn explain(error: String) -> String {
    if error.contains("Local modifications") {
        "Local modifications prevent switching branches".into()
    } else {
        error
    }
}

/// Creates `name` at the current revision, and switches to it when `switch` is set.
#[tauri::command]
async fn create_branch(path: String, name: String, switch: bool) -> Result<Done<BranchState>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        checked(repository.create_branch(&name))?;
        let mut commands = vec![format!("lore branch create {}", arg(&name))];
        if switch {
            checked(repository.switch_branch(&name)).map_err(explain)?;
            commands.push(format!("lore branch switch {}", arg(&name)));
        }
        Ok(Done { value: branch_state(&repository)?, commands })
    })
    .await
}

#[tauri::command]
async fn switch_branch(path: String, name: String) -> Result<Done<BranchState>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        checked(repository.switch_branch(&name)).map_err(explain)?;
        Ok(Done { value: branch_state(&repository)?, commands: vec![format!("lore branch switch {}", arg(&name))] })
    })
    .await
}

/// [`restore_branch`]의 결과. 복원은 됐는데 전환만 못 했으면(로컬 수정 등) `switch_error`에 까닭을 담는다.
#[derive(Serialize)]
struct Restored {
    state: BranchState,
    switch_error: Option<String>,
}

/// 보관 브랜치 `id`를 `name`으로 되살리고, `switch`면 그리로 전환한다. `revision`(보관 전 마지막
/// 리비전)을 모르면 비우거나 생략한다: 백엔드가 `branch latest list`로 구한다.
#[tauri::command]
async fn restore_branch(path: String, id: String, name: String, revision: Option<String>, switch: bool) -> Result<Done<Restored>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        let given = revision.unwrap_or_default();
        let revision = repository.restore_branch(&id, &name, &given)?;
        let mut commands = Vec::new();
        if given.trim().is_empty() {
            commands.push(format!("lore branch latest list --branch {} --limit 1", arg(&id)));
        }
        commands.extend([
            format!("lore branch create {} --id {}", arg(&name), arg(&id)),
            format!("lore branch reset {} --branch {}", arg(&revision), arg(&name)),
            format!("lore branch push {}", arg(&name)),
        ]);
        let mut switch_error = None;
        if switch {
            match checked(repository.switch_branch(&name)).map_err(explain) {
                Ok(_) => commands.push(format!("lore branch switch {}", arg(&name))),
                Err(e) => switch_error = Some(e),
            }
        }
        Ok(Done { value: Restored { state: branch_state(&repository)?, switch_error }, commands })
    })
    .await
}

/// Merges `from` into the current branch: commits on its own when nothing conflicts, otherwise
/// leaves a merge in progress (status.merging) with the conflicted files to settle.
/// What merging `from` into the current branch would bring in and conflict on, as a dry run.
#[tauri::command]
async fn merge_preview(app: tauri::AppHandle, path: String, from: String) -> Result<model::MergePreview, String> {
    let detail = from.clone();
    tracked_read(&app, "merge_preview", &detail, &path, false, move |repo| {
        let mut preview = model::merge_preview(&checked(repo.merge_preview(&from)).map_err(explain)?);
        preview.mark_unmergeable(repo.unmergeable_types());
        Ok(preview)
    })
    .await
}

#[tauri::command]
async fn merge_branch(path: String, from: String, message: String) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        checked(repository.merge_branch(&from, &message)).map_err(explain)?;
        Ok(Done { value: scanned_status(&repository)?, commands: vec![format!("lore branch merge {} --message {}", arg(&from), arg(&message))] })
    })
    .await
}

/// Settles conflicted files (`how`: mine, theirs, edited) or, with `how` empty, marks them conflicted again.
#[tauri::command]
async fn resolve_conflicts(path: String, paths: Vec<String>, how: Option<Resolution>) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        let command = match how {
            Some(how) => {
                checked(repository.merge_resolve(&paths, how))?;
                let verb = match how {
                    Resolution::Mine => "resolve-mine",
                    Resolution::Theirs => "resolve-theirs",
                    Resolution::Edited => "resolve",
                };
                format!("lore branch merge {verb} {}", args(&paths))
            }
            None => {
                checked(repository.merge_unresolve(&paths))?;
                format!("lore branch merge unresolve {}", args(&paths))
            }
        };
        Ok(Done { value: scanned_status(&repository)?, commands: vec![command] })
    })
    .await
}

#[tauri::command]
async fn abort_merge(path: String) -> Result<Done<Status>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        checked(repository.merge_abort())?;
        Ok(Done { value: scanned_status(&repository)?, commands: vec!["lore branch merge abort".into()] })
    })
    .await
}

/// Where a restack run ended, with the status after it.
#[derive(Serialize)]
struct RestackOutcome {
    step: restack::Step,
    status: Status,
}

fn restack_outcome(repository: &Repository, step: restack::Step) -> Result<RestackOutcome, String> {
    Ok(RestackOutcome { step, status: scanned_status(repository)? })
}

fn pick_commands(plan: &restack::Plan, from: usize) -> Vec<String> {
    plan.picks.iter().skip(from).map(|p| format!("lore revision cherry-pick {} --message {}", &p.id[..p.id.len().min(12)], arg(&p.message))).collect()
}

/// My stack against the server (reads the server's history).
#[tauri::command]
async fn stack_info(path: String) -> Result<restack::Stack, String> {
    blocking(move || repository(&path, false).stack()).await
}

/// Which files each pick of `plan` may conflict on, and others' locks on them.
#[tauri::command]
async fn restack_preview(path: String, plan: restack::Plan, old_base: String, old_order: Vec<String>) -> Result<restack::Preview, String> {
    blocking(move || {
        let repository = repository(&path, false);
        let branch = model::status(&repository.status()).map(|s| s.branch_name).unwrap_or_default();
        let locks: Vec<(String, String)> = model::locks(&repository.locks(&branch)).into_iter().map(|l| (l.path, l.owner)).collect();
        restack::preview(&repository, &plan, &old_base, &old_order, &locks, &tome_core::auth::identity_for_path(&path, &identity(), true))
    })
    .await
}

#[tauri::command]
async fn restack_start(path: String, plan: restack::Plan) -> Result<Done<RestackOutcome>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        let step = restack::run(&repository, &plan, 0)?;
        let mut commands = vec![format!("lore branch reset {}", &plan.onto[..plan.onto.len().min(12)]), format!("lore revision sync {}", &plan.onto[..plan.onto.len().min(12)])];
        commands.extend(pick_commands(&plan, 0));
        Ok(Done { value: restack_outcome(&repository, step)?, commands })
    })
    .await
}

/// Folds consecutive drafts into one revision, then applies the drafts above it again; a
/// conflict there ends the fold with everything put back, like a restack.
#[tauri::command]
async fn fold_drafts(path: String, fold: restack::Fold) -> Result<Done<RestackOutcome>, String> {
    blocking(move || {
        let repository = repository(&path, false);
        let (step, plan) = restack::fold(&repository, &fold)?;
        let short = |id: &str| id[..id.len().min(12)].to_string();
        let mut commands = vec![
            format!("lore branch reset {}", short(&fold.base)),
            format!("lore revision sync {}", short(&fold.base)),
            format!("lore file reset --revision {} <files changed in the group>", short(fold.group.last().map(String::as_str).unwrap_or(""))),
            format!("lore commit {}", arg(&fold.message)),
        ];
        commands.extend(pick_commands(&plan, 0));
        Ok(Done { value: restack_outcome(&repository, step)?, commands })
    })
    .await
}

/// Every branch's revisions laid out in lanes (the Smartlog's full view).
#[tauri::command]
async fn graph(app: tauri::AppHandle, path: String, offline: bool) -> Result<Done<tome_core::Graph>, String> {
    tracked_read(&app, "graph", "", &path, offline, move |repository| {
        let graph = repository.graph(300)?;
        let flag = if offline { " --offline" } else { "" };
        Ok(Done { value: graph, commands: vec![format!("lore branch list{flag}"), format!("lore history 300 --branch <each>{flag}")] })
    })
    .await
}

/// Long reads the window names, times and can cancel (Lore 0.16 cancel tokens, as Lore Desktop
/// 0.15.1 shows its own long reads). Each has a token; `cancel_read` cancels it.
#[derive(Default)]
struct Reads {
    next: std::sync::atomic::AtomicU64,
    running: std::sync::Mutex<std::collections::HashMap<u64, (std::sync::Arc<CancelToken>, bool)>>,
}

/// `lore-read`: a long read started (`done` false) or ended. `kind` names it for the window.
#[derive(Serialize, Clone)]
struct ReadEvent {
    id: u64,
    kind: String,
    detail: String,
    started: u64,
    done: bool,
    cancelled: bool,
}

/// Runs `work` on the repository at `path` with calls that take a fresh cancel token, and tells
/// the window when it starts and ends. A cancelled read fails with "Cancelled", whatever part of
/// it had finished.
async fn tracked_read<T: Send + 'static>(app: &tauri::AppHandle, kind: &str, detail: &str, path: &str, offline: bool, work: impl FnOnce(&Repository) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let token = std::sync::Arc::new(CancelToken::new());
    let reads = app.state::<Reads>();
    let id = reads.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
    reads.running.lock().unwrap().insert(id, (token.clone(), false));
    let started = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let event = |done: bool, cancelled: bool| ReadEvent { id, kind: kind.into(), detail: detail.into(), started, done, cancelled };
    let _ = app.emit("lore-read", event(false, false));
    let mut repository = repository(path, offline);
    repository.cancel = token.id();
    let result = blocking(move || work(&repository)).await;
    let cancelled = app.state::<Reads>().running.lock().unwrap().remove(&id).is_some_and(|(_, cancelled)| cancelled);
    let _ = app.emit("lore-read", event(true, cancelled));
    if cancelled { Err("Cancelled".into()) } else { result }
}

/// Cancels the long read `id` (see [`tracked_read`]); a read that already ended is left alone.
#[tauri::command]
fn cancel_read(app: tauri::AppHandle, id: u64) {
    if let Some((token, cancelled)) = app.state::<Reads>().running.lock().unwrap().get_mut(&id) {
        *cancelled = true;
        token.cancel();
    }
}

/// 모든 브랜치의 트리와 가로 시간축을 계산한다. `days`가 있으면 최근 그 일수의 기록만 읽는다.
#[tauri::command]
async fn branch_explorer(app: tauri::AppHandle, path: String, offline: bool, archived: bool, timezone_offset_minutes: i32, days: Option<u32>) -> Result<tome_core::branch_explorer::Layout, String> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let since = tome_core::branch_explorer::since_days(now, days);
    let kind = if offline { "branch_explorer_local" } else { "branch_explorer" };
    tracked_read(&app, kind, "", &path, offline, move |repository| repository.branch_explorer_since(archived, timezone_offset_minutes, since)).await
}

/// 작업본 안의 중첩 저장소 중 `paths`가 놓인 것의 루트(작업본 기준 상대 경로).
#[tauri::command]
async fn nested_repositories(path: String, paths: Vec<String>) -> Result<Vec<String>, String> {
    blocking(move || Ok(tome_core::nested::nested_roots(std::path::Path::new(&path), &paths))).await
}

/// A revision's changed files (folders left out) with their diffs: against its first parent,
/// or none for a first revision (Lore has no empty side to diff from there).
#[derive(Serialize)]
struct RevisionChanges {
    files: Vec<model::DiffFile>,
    patches: Vec<model::FilePatch>,
    first_revision: bool,
}

#[tauri::command]
async fn revision_changes(app: tauri::AppHandle, path: String, revision: String, parent: String, offline: bool) -> Result<RevisionChanges, String> {
    tracked_read(&app, "revision_changes", "", &path, offline, move |repository| {
        let files: Vec<model::DiffFile> = model::delta_files(&checked(repository.changes(&revision))?).into_iter().filter(|f| !f.directory && f.action != "keep").collect();
        if parent.is_empty() {
            return Ok(RevisionChanges { files, patches: Vec::new(), first_revision: true });
        }
        // Text diffs for up to 300 files; binary ones come back as markers.
        let paths: Vec<String> = files.iter().take(300).map(|f| f.path.clone()).collect();
        let patches = if paths.is_empty() { Vec::new() } else { model::patches(&checked(repository.file_diff(&paths, &parent, &revision, 3))?) };
        Ok(RevisionChanges { files, patches, first_revision: false })
    })
    .await
}

/// The revisions that changed `file`, newest first (asks the server unless offline).
#[tauri::command]
async fn file_history(app: tauri::AppHandle, path: String, file: String, offline: bool) -> Result<Done<Vec<model::FileRevision>>, String> {
    let detail = file.clone();
    tracked_read(&app, "file_history", &detail, &path, offline, move |repository| {
        let history = repository.file_history(&file, 200)?;
        Ok(Done { value: history, commands: vec![format!("lore file history {}", arg(&file))] })
    })
    .await
}

/// Which revision last changed each line of `file` as it is on disk (`lore file audit`).
#[tauri::command]
async fn file_audit(app: tauri::AppHandle, path: String, file: String, offline: bool) -> Result<Done<model::FileAudit>, String> {
    let detail = file.clone();
    tracked_read(&app, "file_audit", &detail, &path, offline, move |repository| {
        let audit = repository.file_audit(&file)?;
        Ok(Done { value: audit, commands: vec![format!("lore file audit {}", arg(&file))] })
    })
    .await
}

/// One file's change in `revision` against `parent` (empty for a first revision: no diff).
#[tauri::command]
async fn file_patch(path: String, file: String, revision: String, parent: String, offline: bool, ignore_whitespace: Option<bool>) -> Result<Option<model::FilePatch>, String> {
    blocking(move || {
        if parent.is_empty() {
            return Ok(None);
        }
        let result = checked(repository(&path, offline).file_diff_with(&[file.clone()], &parent, &revision, 3, ignore_whitespace.unwrap_or(false)))?;
        Ok(model::patches(&result).into_iter().next())
    })
    .await
}

/// The working copy's edits to `files` against the current revision.
#[tauri::command]
async fn working_patches(path: String, files: Vec<String>, ignore_whitespace: Option<bool>) -> Result<Vec<model::FilePatch>, String> {
    blocking(move || {
        let repository = repository(&path, true);
        let status = model::status(&checked(repository.status())?).ok_or("status returned nothing")?;
        Ok(model::patches(&checked(repository.file_diff_with(&files, &status.revision, "", 3, ignore_whitespace.unwrap_or(false)))?))
    })
    .await
}

/// The repositories on a Lore server (`lore://host:port`).
#[tauri::command]
async fn list_repositories(server: String) -> Result<Done<Vec<RemoteRepository>>, String> {
    blocking(move || {
        let repositories = model::repositories(&checked(tome_core::list_repositories(&server, &identity()))?);
        Ok(Done { value: repositories, commands: vec![format!("lore repository list {}", arg(&server))] })
    })
    .await
}

/// A package's class and thumbnail for the asset grid; the image is a `data:` URL.
#[derive(Serialize, Clone)]
struct AssetPreview {
    path: String,
    /// Empty when the package has no thumbnail table (maps, data assets, unreadable files).
    class: String,
    image: Option<String>,
    width: i32,
    height: i32,
}

/// Previews already read: file path -> (size, modified, preview). A changed file is read again.
#[derive(Default)]
struct Previews(std::sync::Mutex<std::collections::HashMap<std::path::PathBuf, (u64, std::time::SystemTime, AssetPreview)>>);

fn data_url(mime: &str, data: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = format!("data:{mime};base64,");
    out.reserve(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (*b as u32) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { ALPHABET[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

#[tauri::command]
async fn list_assets(path: String, folder: String) -> Result<tome_core::assets::Listing, String> {
    blocking(move || tome_core::assets::list(std::path::Path::new(path.trim()), &folder)).await
}

/// Source images larger than this get no thumbnail (the whole file goes to the page as a data URL).
const MEDIA_PREVIEW_LIMIT: u64 = 16 << 20;
/// Sounds and 3D models larger than this do not open in TOME.
const MEDIA_PLAY_LIMIT: u64 = 64 << 20;

/// The lower-case extension and MIME type of a source image or sound.
fn media(file: &str) -> Option<(String, &'static str)> {
    let kind = file.rsplit_once('.')?.1.to_ascii_lowercase();
    let mime = tome_core::assets::media_mime(&kind)?;
    Some((kind, mime))
}

/// A source sound or 3D model (or image) in the working copy as a data URL, for the details' player or viewer.
#[tauri::command]
async fn asset_media(path: String, file: String) -> Result<String, String> {
    blocking(move || {
        let (_, mime) = media(&file).ok_or("not a media file")?;
        let full = tome_core::assets::resolve(std::path::Path::new(path.trim()), &file).ok_or("not a file in the working copy")?;
        let size = std::fs::metadata(&full).map_err(|e| e.to_string())?.len();
        if size > MEDIA_PLAY_LIMIT {
            return Err(format!("too_large:{size}"));
        }
        Ok(data_url(mime, &std::fs::read(&full).map_err(|e| e.to_string())?))
    })
    .await
}

#[tauri::command]
async fn asset_previews(app: tauri::AppHandle, path: String, files: Vec<String>) -> Result<Vec<AssetPreview>, String> {
    blocking(move || {
        let root = std::path::PathBuf::from(path.trim());
        let previews = app.state::<Previews>();
        Ok(files
            .into_iter()
            .filter_map(|file| {
                let full = tome_core::assets::resolve(&root, &file)?;
                let meta = std::fs::metadata(&full).ok()?;
                let stamp = (meta.len(), meta.modified().ok()?);
                if let Some((size, modified, preview)) = previews.0.lock().unwrap().get(&full)
                    && (*size, *modified) == stamp
                {
                    return Some(preview.clone());
                }
                let preview = match media(&file) {
                    // A source image is its own thumbnail (up to MEDIA_PREVIEW_LIMIT); a sound has
                    // none and plays from asset_media in the details.
                    Some((kind, mime)) => AssetPreview {
                        class: format!("{} ({})", if mime.starts_with("audio/") { "Sound" } else if mime.starts_with("model/") { "Mesh" } else { "Texture" }, kind.to_uppercase()),
                        image: (mime.starts_with("image/") && meta.len() <= MEDIA_PREVIEW_LIMIT)
                            .then(|| std::fs::read(&full).ok()).flatten().map(|data| data_url(mime, &data)),
                        path: file,
                        width: 0,
                        height: 0,
                    },
                    None => {
                        let found = tome_core::uasset::preview_file(&full);
                        let thumbnail = found.as_ref().and_then(|p| p.thumbnail.as_ref());
                        AssetPreview {
                            path: file,
                            class: found.as_ref().map(|p| p.class.clone()).unwrap_or_default(),
                            image: thumbnail.map(|t| data_url(t.mime, &t.data)),
                            width: thumbnail.map_or(0, |t| t.width),
                            height: thumbnail.map_or(0, |t| t.height),
                        }
                    }
                };
                previews.0.lock().unwrap().insert(full, (stamp.0, stamp.1, preview.clone()));
                Some(preview)
            })
            .collect())
    })
    .await
}

/// What TOME remembers between runs (`settings.json` in the app config folder).
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Settings {
    language: String,
    /// 기본값 false로 이전 설정에서도 자동 확인을 켠다.
    update_check_disabled: bool,
    update_skipped_version: String,
    /// Set once the first-run setup is finished.
    setup_done: bool,
    /// `lore://host:port` of the team's Lore server.
    server: String,
    /// Working copies opened, most recent first.
    recent: Vec<String>,
    offline: bool,
    /// Who I am to Lore: the author name on a server without authentication.
    identity: String,
    /// My own custom tools.
    tools: Vec<Tool>,
    /// Working copy root -> fingerprint of the `.tome/tools.json` content I trusted there.
    trusted_tools: std::collections::BTreeMap<String, String>,
    /// `programmer` (history and branches first) or `artist` (assets with thumbnails first).
    mode: String,
    /// Branch groups (the part before `/`, e.g. `auto`) folded away in the branch list.
    collapsed_branch_groups: Vec<String>,
}

fn settings_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("settings.json"))
}

fn read_settings(app: &tauri::AppHandle) -> Result<Settings, String> {
    let path = settings_path(app)?;
    let settings: Settings = std::fs::read_to_string(path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
    if let Ok(mut current) = IDENTITY.write() {
        *current = settings.identity.clone();
    }
    Ok(settings)
}

/// A name to suggest for the identity: the OS user name.
#[tauri::command]
fn default_identity() -> String {
    std::env::var("USERNAME").or_else(|_| std::env::var("USER")).unwrap_or_default()
}

// 로그인은 앱 프로세스에서 실행하여 Lore 토큰 캐시도 같이 갱신한다.
#[derive(Default)]
struct AuthFlow(std::sync::Mutex<Option<(String, bool)>>);

impl AuthFlow {
    fn begin(&self, id: &str) -> Result<(), String> {
        let mut active = self.0.lock().unwrap();
        if active.is_some() { return Err("Login already in progress".into()); }
        *active = Some((id.into(), false));
        Ok(())
    }
    fn running(&self) -> bool { self.0.lock().unwrap().is_some() }
    fn allows(&self, id: &str) -> bool { self.0.lock().unwrap().as_ref().is_some_and(|(current, cancelled)| current == id && !cancelled) }
    fn cancel(&self, id: &str) {
        if let Some((current, cancelled)) = self.0.lock().unwrap().as_mut() {
            if current == id { *cancelled = true; }
        }
    }
    fn finish(&self, id: &str) -> bool {
        let mut active = self.0.lock().unwrap();
        if active.as_ref().is_some_and(|(current, _)| current == id) {
            return active.take().unwrap().1;
        }
        true
    }
}


#[derive(Serialize)]
struct AuthStatus {
    #[serde(flatten)]
    state: tome_core::AuthState,
    login_in_progress: bool,
}

#[tauri::command]
async fn auth_state(app: tauri::AppHandle, path: String, remote_url: Option<String>) -> Result<AuthStatus, String> {
    blocking(move || Ok(AuthStatus {
        state: tome_core::auth::state(&path, remote_url.as_deref().unwrap_or("")),
        login_in_progress: app.state::<AuthFlow>().running(),
    })).await
}

#[tauri::command]
async fn auth_login(app: tauri::AppHandle, path: String, remote_url: String, id: String, on_event: tauri::ipc::Channel<serde_json::Value>) -> Result<(), String> {
    app.state::<AuthFlow>().begin(&id)?;
    let request_id = id.clone();
    let sender = app.clone();
    let result = blocking(move || {
        let result = tome_core::auth::login(&path, &remote_url, &mut |event| {
            let flow = sender.state::<AuthFlow>();
            if flow.allows(&id) {
                let _ = on_event.send(event.clone());
            }
        });
        checked(result).map(|_| ())
    }).await;
    if app.state::<AuthFlow>().finish(&request_id) { Err("Cancelled".into()) } else { result }
}

#[tauri::command]
fn auth_cancel(app: tauri::AppHandle, id: String) {
    app.state::<AuthFlow>().cancel(&id);
}

#[tauri::command]
async fn auth_logout(app: tauri::AppHandle, path: String, remote_url: String) -> Result<(), String> {
    app.state::<AuthFlow>().begin("logout")?;
    let result = blocking(move || tome_core::auth::logout(&path, &remote_url)).await;
    app.state::<AuthFlow>().finish("logout");
    // The stored login is gone (also when revoking it at the provider failed), but connections
    // Lore already opened stay authenticated and its C interface cannot drop them: restart, so
    // nothing keeps working as the old user. The page gets a moment to say so first.
    if result.is_ok() || result.as_ref().is_err_and(|e| e.starts_with(tome_core::auth::REVOKE_FAILED)) {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1200));
            app.restart();
        });
    }
    result
}

/// 로그인 이벤트로 받은 HTTP(S) URL만 시스템 브라우저로 연다. 셸은 사용하지 않는다.
#[tauri::command]
fn auth_open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) || url.chars().any(char::is_control) {
        return Err("Invalid login URL".into());
    }
    #[cfg(target_os = "macos")]
    let mut command = { let mut c = std::process::Command::new("open"); c.arg(&url); c };
    #[cfg(target_os = "windows")]
    let mut command = { let mut c = std::process::Command::new("rundll32.exe"); c.arg("url.dll,FileProtocolHandler").arg(&url); c };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let mut command = { let mut c = std::process::Command::new("xdg-open"); c.arg(&url); c };
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// The tools for a working copy: mine, and the project's from `.tome/tools.json` with whether
/// I trusted its current content.
#[derive(Serialize)]
struct ToolSet {
    personal: Vec<Tool>,
    project: Vec<Tool>,
    /// `.tome/tools.json` exists but cannot be read.
    project_error: String,
    project_trusted: bool,
}

#[tauri::command]
fn list_tools(app: tauri::AppHandle, path: String) -> Result<ToolSet, String> {
    let settings = read_settings(&app)?;
    if path.trim().is_empty() {
        // No working copy open: only my own tools (never a relative .tome/tools.json).
        return Ok(ToolSet { personal: settings.tools, project: Vec::new(), project_error: String::new(), project_trusted: false });
    }
    let root = std::path::Path::new(&path);
    let (project, project_error) = match tools::read_project(root) {
        Ok(project) => (project, String::new()),
        Err(error) => (Vec::new(), error),
    };
    let print = tools::fingerprint(root);
    let project_trusted = !print.is_empty() && settings.trusted_tools.get(&path) == Some(&print);
    Ok(ToolSet { personal: settings.tools, project, project_error, project_trusted })
}

/// Trusts the project tools file as it is now (after the user has read it).
#[tauri::command]
fn trust_project_tools(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let mut settings = read_settings(&app)?;
    let print = tools::fingerprint(std::path::Path::new(&path));
    if print.is_empty() {
        return Err(".tome/tools.json was not found".into());
    }
    settings.trusted_tools.insert(path, print);
    save_settings(app, settings)
}

/// Writes `.tome/tools.json` (to commit and share it) and trusts what I wrote.
#[tauri::command]
fn save_project_tools(app: tauri::AppHandle, path: String, tools: Vec<Tool>) -> Result<(), String> {
    tools::write_project(std::path::Path::new(&path), &tools)?;
    trust_project_tools(app, path)
}

/// Finds the tool by id where it lives (never trusting a tool sent by the page): a project
/// tool runs only while the file's content is the one I trusted (see `tools::find`).
fn find_tool(app: &tauri::AppHandle, path: &str, project: bool, id: &str) -> Result<Tool, String> {
    let settings = read_settings(app)?;
    let trusted = settings.trusted_tools.get(path).map(String::as_str);
    tools::find(&settings.tools, std::path::Path::new(path), trusted, project, id)
}

/// The command line a tool would run, for the confirmation dialog.
#[tauri::command]
fn preview_tool(app: tauri::AppHandle, path: String, project: bool, id: String, selection: Selection) -> Result<String, String> {
    let tool = find_tool(&app, &path, project, &id)?;
    Ok(tools::expand(&tool, std::path::Path::new(&path), &selection)?.display())
}

#[tauri::command]
async fn run_tool(app: tauri::AppHandle, path: String, project: bool, id: String, selection: Selection) -> Result<tools::Output, String> {
    let tool = find_tool(&app, &path, project, &id)?;
    blocking(move || {
        let invocation = tools::expand(&tool, std::path::Path::new(&path), &selection)?;
        tools::run(&invocation, tool.run)
    })
    .await
}

#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Result<Settings, String> {
    read_settings(&app)
}


#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    let path = settings_path(&app)?;
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    if let Ok(mut current) = IDENTITY.write() {
        *current = settings.identity;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Lore 0.15 puts this name in front of `lore/<version>` in the user agent, so the server's
    // logs tell TOME's requests apart. Job workers inherit it.
    if std::env::var_os("LORE_USER_AGENT").is_none() {
        // SAFETY: set at start-up, before Tauri or Lore start any thread.
        unsafe { std::env::set_var("LORE_USER_AGENT", concat!("TOME/", env!("CARGO_PKG_VERSION"))) };
    }
    tauri::Builder::default()
        .manage(Watch::default())
        .manage(AuthFlow::default())
        .manage(Jobs::default())
        .manage(Reads::default())
        .manage(Previews::default())
        .manage(updater::UpdateState::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            updater::update_check,
            updater::update_install,
            updater::update_open_release,
            open_repository,
            branch_history,
            working_status,
            stage_files,
            reset_local_changes,
            commit,
            revert_revision,
            pick_revision,
            sync_to_revision,
            outside_view,
            add_to_view,
            server_views,
            save_server_view,
            lock_board,
            lock_files,
            read_view,
            asset_media,
            add_to_ignore,
            reveal_file,
            open_file,
            open_file_with,
            apply_view,
            list_repositories,
            graph,
            branch_explorer,
            nested_repositories,
            start_job,
            cancel_job,
            cancel_read,
            watch_repository,
            instance_delete,
            instance_move,
            create_branch,
            switch_branch,
            restore_branch,
            merge_branch,
            merge_preview,
            resolve_conflicts,
            abort_merge,
            revision_changes,
            working_patches,
            file_history,
            file_audit,
            file_patch,
            load_settings,
            save_settings,
            default_identity,
            auth_state,
            auth_login,
            auth_cancel,
            auth_logout,
            auth_open_url,
            list_tools,
            trust_project_tools,
            save_project_tools,
            preview_tool,
            run_tool,
            list_assets,
            asset_previews,
            stack_info,
            restack_preview,
            restack_start,
            fold_drafts
        ])
        .build(tauri::generate_context!())
        .expect("error while building TOME")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // Stop running jobs, end the subscription, then let Lore store what it holds.
                for (_, mut job) in app.state::<Jobs>().running.lock().unwrap().drain() {
                    let _ = job.child.kill();
                }
                drop(app.state::<Watch>().0.lock().unwrap().take());
                tome_core::ops::finish("");
            }
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn cancelled_login_blocks_overlap_and_rejects_late_events() {
        let flow = super::AuthFlow::default();
        flow.begin("first").unwrap();
        assert!(flow.allows("first"));
        flow.cancel("other");
        assert!(flow.allows("first"));
        flow.cancel("first");
        assert!(!flow.allows("first"));
        assert!(flow.begin("second").is_err());
        assert!(flow.finish("first"));
        flow.begin("second").unwrap();
        assert!(!flow.allows("first"));
        assert!(flow.finish("first"));
        assert!(flow.running());
        assert!(flow.allows("second"));
        assert!(!flow.finish("second"));
        assert!(!flow.running());
    }
    #[test]
    fn media_files_are_known_by_extension() {
        assert_eq!(super::media("Content/Audio/Hit.WAV"), Some(("wav".into(), "audio/wav")));
        assert_eq!(super::media("Art/icon.jpeg"), Some(("jpeg".into(), "image/jpeg")));
        assert_eq!(super::media("Art/Knight.FBX"), Some(("fbx".into(), "model/x-fbx")));
        assert_eq!(super::media("Content/Hero.uasset"), None);
        assert_eq!(super::media("noext"), None);
    }

    #[test]
    fn data_urls_are_base64() {
        assert_eq!(super::data_url("image/png", b""), "data:image/png;base64,");
        assert_eq!(super::data_url("a", b"f"), "data:a;base64,Zg==");
        assert_eq!(super::data_url("a", b"fo"), "data:a;base64,Zm8=");
        assert_eq!(super::data_url("a", b"foo"), "data:a;base64,Zm9v");
        assert_eq!(super::data_url("a", &[0xFF, 0xD8, 0xFF, 0xE0]), "data:a;base64,/9j/4A==");
    }
}
