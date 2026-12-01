//! Restack: move my unpushed revisions (the stack) onto another base, or reorder them, by
//! resetting the branch to the base and cherry-picking each revision again in order.
//!
//! The pick is Lore's C interface `lore_revision_cherry_pick_async`. Settling or aborting a
//! conflicted pick is not in the C interface (as of 0.14 only the library has it), so TOME does
//! not offer it: the dialog refuses a plan whose picks may conflict ([`PickPreview::risks`]), and
//! a pick that conflicts anyway ends the restack with the branch and files put back.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::model::{self, Revision};
use crate::{CallResult, Repository};

/// How many revisions are read back when looking for where my stack leaves the server's history.
const DEPTH: u32 = 200;

/// My stack against the server: what restack moves, and what it can move onto.
#[derive(Debug, Clone, Serialize)]
pub struct Stack {
    /// My revisions on this branch that the server does not have, newest first.
    pub drafts: Vec<Revision>,
    /// Where the stack leaves the server's history (the last revision both have); None when
    /// there are no drafts or nothing in common was found.
    pub fork: Option<Revision>,
    /// Server revisions after the fork that I do not have yet, newest first.
    pub incoming: Vec<Revision>,
    /// The server's latest revision on this branch (empty when unknown).
    pub remote_head: String,
}

impl Repository {
    /// My stack on the current branch. Reads the server's history (online) when the server's
    /// head is not mine; offline, `incoming` is empty and drafts are told by revision number.
    pub fn stack(&self) -> Result<Stack, String> {
        let status = model::status(&self.status()).ok_or("status returned nothing")?;
        let local = model::history(&self.history(&status.branch_name, DEPTH));
        let remote_head = status.remote_revision.clone();
        if remote_head.is_empty() || remote_head == status.revision {
            return Ok(Stack { drafts: Vec::new(), fork: None, incoming: Vec::new(), remote_head });
        }
        let online = Repository { path: self.path.clone(), offline: false, identity: self.identity.clone() };
        let remote_result = online.history_from(&remote_head, DEPTH);
        if !remote_result.ok() {
            return Err(remote_result.error);
        }
        let remote = model::history(&remote_result);
        let on_server: HashSet<&str> = remote.iter().map(|r| r.id.as_str()).collect();
        let fork_at = local.iter().position(|r| on_server.contains(r.id.as_str()));
        let drafts = local[..fork_at.unwrap_or(local.len())].to_vec();
        let fork = fork_at.map(|i| local[i].clone());
        let mine: HashSet<&str> = local.iter().map(|r| r.id.as_str()).collect();
        let incoming = remote.iter().take_while(|r| !mine.contains(r.id.as_str())).cloned().collect();
        Ok(Stack { drafts, fork, incoming, remote_head })
    }
}

/// One revision to apply again.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Pick {
    pub id: String,
    pub message: String,
}

/// A restack: reset the branch to `onto`, then apply `picks` in order (oldest first).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    pub onto: String,
    pub picks: Vec<Pick>,
    /// The branch head before the restack, to go back to on abort.
    pub original_head: String,
}

/// A file a pick changes that the new order puts different changes under (the new base's, or
/// another pick's that moved across it): it may conflict.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Risk {
    pub path: String,
    /// Binary files cannot be merged: one side has to be chosen.
    pub binary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PickPreview {
    pub id: String,
    pub message: String,
    pub files: Vec<String>,
    pub risks: Vec<Risk>,
    /// Files it changes that someone else has locked: (path, owner).
    pub locked: Vec<(String, String)>,
    /// A merge revision: applied again it becomes an ordinary revision (the merge link is lost).
    pub merge: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Preview {
    pub picks: Vec<PickPreview>,
    /// Files changed between the old base and the new one.
    pub base_changes: Vec<String>,
}

/// What a run of the plan ended with.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Step {
    /// Every pick applied: the new head.
    Done {
        head: String,
        /// Picks whose changes the new base already had: they would have made empty
        /// revisions, so they were left out.
        skipped: Vec<String>,
    },
}

fn changed_files(repository: &Repository, revision: &str) -> Result<Vec<String>, String> {
    let result = repository.changes(revision);
    if !result.ok() {
        return Err(result.error);
    }
    Ok(model::delta_files(&result).into_iter().filter(|f| !f.directory).map(|f| f.path).collect())
}

fn ok(result: CallResult, what: &str) -> Result<CallResult, String> {
    if result.ok() { Ok(result) } else { Err(format!("{what}: {}", result.error)) }
}

/// Which files each pick may conflict on. `old_order` is the stack oldest first as it is now,
/// `old_base` the revision it sits on; `locks` are (path, owner) on this branch, `me` my identity.
pub fn preview(repository: &Repository, plan: &Plan, old_base: &str, old_order: &[String], locks: &[(String, String)], me: &str) -> Result<Preview, String> {
    let base_changes = if plan.onto == old_base {
        Vec::new()
    } else {
        let online = Repository { path: repository.path.clone(), offline: false, identity: repository.identity.clone() };
        let result = ok(online.revision_diff(old_base, &plan.onto), "comparing the bases")?;
        model::diff_files(&result).into_iter().filter(|f| !f.directory).map(|f| f.path).collect()
    };
    let mut files: HashMap<&str, Vec<String>> = HashMap::new();
    for pick in &plan.picks {
        files.insert(&pick.id, changed_files(repository, &pick.id)?);
    }
    let old_position = |id: &str| old_order.iter().position(|o| o == id);
    let mut merges = HashSet::new();
    for pick in &plan.picks {
        let info = ok(repository.changes(&pick.id), "reading the revision")?;
        // The second parent of a merge; all zeros otherwise.
        let merged = info.data("revisionInfo").next().and_then(|d| d["parent"][1].as_str()).is_some_and(|p| !p.is_empty() && p != model::NO_HASH);
        if merged {
            merges.insert(pick.id.as_str());
        }
    }
    let picks = plan
        .picks
        .iter()
        .enumerate()
        .map(|(i, pick)| {
            // What it sits on that differs from before: the new base's changes, picks moved before
            // it, and picks it used to sit on that now come after it.
            let mut before: HashSet<&str> = base_changes.iter().map(String::as_str).collect();
            for (j, other) in plan.picks.iter().enumerate() {
                let moved = if j < i { old_position(&other.id) > old_position(&pick.id) } else { j > i && old_position(&other.id) < old_position(&pick.id) };
                if moved {
                    before.extend(files[other.id.as_str()].iter().map(String::as_str));
                }
            }
            let mine = &files[pick.id.as_str()];
            PickPreview {
                id: pick.id.clone(),
                message: pick.message.clone(),
                risks: mine.iter().filter(|f| before.contains(f.as_str())).map(|f| Risk { path: f.clone(), binary: model::is_binary_path(f) }).collect(),
                locked: locks.iter().filter(|(path, owner)| owner != me && mine.contains(path)).cloned().collect(),
                merge: merges.contains(pick.id.as_str()),
                files: mine.clone(),
            }
        })
        .collect();
    Ok(Preview { picks, base_changes })
}

/// Applies the plan's picks from `from` on; with `from == 0` it first resets the branch to
/// `onto` (the working copy must have no changes). Stops at the first pick that conflicts.
/// A pick that changes nothing on the new base (the base already has it) is left out. If
/// anything fails after the branch was moved, the branch and files are put back as they were.
pub fn run(repository: &Repository, plan: &Plan, from: usize) -> Result<Step, String> {
    if from == 0 {
        let status = model::status(&ok(repository.scan_status(), "status")?).ok_or("status returned nothing")?;
        if !status.merging.is_empty() {
            return Err("a merge is in progress: finish or abort it first".into());
        }
        if status.files.iter().any(|f| !f.directory) {
            return Err("the working copy has uncommitted changes: commit or revert them first".into());
        }
    }
    apply(repository, plan, from, from == 0).map_err(|error| match abort(repository, plan) {
        Ok(()) => format!("{error}; the branch and files were put back as they were before the restack"),
        Err(back) => format!("{error}; putting the branch back also failed ({back}): reset it to {} by hand", plan.original_head),
    })
}

fn head(repository: &Repository) -> Result<String, String> {
    Ok(model::status(&repository.status()).ok_or("status returned nothing")?.revision)
}

fn apply(repository: &Repository, plan: &Plan, from: usize, reset: bool) -> Result<Step, String> {
    if reset {
        ok(repository.branch_reset(&plan.onto), "resetting the branch")?;
        ok(repository.sync_to(&plan.onto, false), "syncing to the new base")?;
    }
    let mut skipped = Vec::new();
    for pick in plan.picks.iter().skip(from) {
        let before = head(repository)?;
        let result = ok(repository.cherry_pick(&pick.id, &pick.message), &format!("applying \"{}\"", pick.message))?;
        let conflicted = result.data("cherryPickStartEnd").any(|d| d["hasConflicts"].as_u64().unwrap_or(0) != 0);
        if conflicted {
            let files: Vec<String> = result.data("cherryPickConflictFile").filter_map(|d| d["path"].as_str().map(str::to_string)).collect();
            return Err(format!("\"{}\" conflicts on {} (restack cannot settle conflicts yet)", pick.message, files.join(", ")));
        }
        if drop_if_empty(repository, &before)? {
            skipped.push(pick.id.clone());
        }
    }
    Ok(Step::Done { head: head(repository)?, skipped })
}

/// Lore commits a pick even when it changes nothing; such a revision is taken off the branch
/// again (the files are the same either way). True when it was.
fn drop_if_empty(repository: &Repository, before: &str) -> Result<bool, String> {
    let now = head(repository)?;
    if now == before {
        return Ok(false);
    }
    // The revision's own delta cannot tell: a cherry-pick lists every file it merged as
    // "keep", changed or not. Compare the two revisions' files instead.
    let diff = ok(repository.revision_diff(before, &now), "checking for an empty revision")?;
    if model::diff_files(&diff).iter().any(|f| !f.directory) {
        return Ok(false);
    }
    ok(repository.branch_reset(before), "leaving out an empty revision")?;
    Ok(true)
}

/// Gives up: puts the branch and working copy back as they were. A conflicted pick in progress
/// is dropped with public calls only (the C interface has no cherry-pick abort): its staged files
/// are unstaged, since Lore refuses to reset a branch over a staged state, and its file changes
/// reset, since it refuses one over local modifications.
pub fn abort(repository: &Repository, plan: &Plan) -> Result<(), String> {
    let status = model::status(&ok(repository.scan_status(), "status")?).ok_or("status returned nothing")?;
    let staged: Vec<String> = status.files.iter().filter(|f| f.staged || f.unresolved).map(|f| f.path.clone()).collect();
    if !staged.is_empty() {
        ok(repository.unstage(&staged), "unstaging the pick")?;
    }
    // The pick's file changes (conflict markers included) go back to the revision it started on.
    let changed: Vec<String> = status.files.iter().filter(|f| !f.directory).map(|f| f.path.clone()).collect();
    if !changed.is_empty() {
        ok(repository.reset_files_to(&changed, &status.revision), "dropping the pick's file changes")?;
    }
    ok(repository.branch_reset(&plan.original_head), "resetting the branch back")?;
    ok(repository.sync_to(&plan.original_head, true), "syncing back")?;
    Ok(())
}

/// Folding consecutive drafts into one revision.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Fold {
    /// The revision the group sits on.
    pub base: String,
    /// The drafts to fold, oldest first (consecutive, the first one's parent is `base`).
    pub group: Vec<String>,
    /// The message of the folded revision.
    pub message: String,
    /// Drafts above the group, oldest first: applied again on top of the folded revision.
    pub rest: Vec<Pick>,
    /// The branch head before the fold, to go back to on abort.
    pub original_head: String,
}

/// Folds `fold.group` into one revision with the group's combined changes: the branch goes
/// back to the base, the files that differ between the base and the group's last revision are
/// written as they are there, and that is committed. The drafts above are then applied again
/// like a restack, so a conflict stops the same way (continue or abort with the returned plan).
/// Anything failing puts the branch and files back as they were.
pub fn fold(repository: &Repository, fold: &Fold) -> Result<(Step, Plan), String> {
    let last = fold.group.last().ok_or("nothing to fold")?.clone();
    if fold.group.len() < 2 {
        return Err("fold needs at least two revisions".into());
    }
    let status = model::status(&ok(repository.scan_status(), "status")?).ok_or("status returned nothing")?;
    if !status.merging.is_empty() {
        return Err("a merge is in progress: finish or abort it first".into());
    }
    if status.files.iter().any(|f| !f.directory) {
        return Err("the working copy has uncommitted changes: commit or revert them first".into());
    }
    let back = Plan { onto: fold.base.clone(), picks: Vec::new(), original_head: fold.original_head.clone() };
    let folded = (|| -> Result<String, String> {
        let diff = ok(repository.revision_diff(&fold.base, &last), "comparing the group with its base")?;
        let files: Vec<String> = model::diff_files(&diff).into_iter().filter(|f| !f.directory).map(|f| f.path).collect();
        ok(repository.branch_reset(&fold.base), "resetting the branch")?;
        ok(repository.sync_to(&fold.base, false), "syncing to the base")?;
        if files.is_empty() {
            return head(repository);
        }
        ok(repository.reset_files_to(&files, &last), "writing the folded files")?;
        let changed: Vec<String> = model::status(&ok(repository.scan_status(), "status")?)
            .ok_or("status returned nothing")?
            .files
            .into_iter()
            .filter(|f| !f.directory)
            .map(|f| f.path)
            .collect();
        if !changed.is_empty() {
            ok(repository.stage(&changed), "staging the folded files")?;
            ok(repository.commit(&fold.message), "committing the folded revision")?;
        }
        head(repository)
    })()
    .map_err(|error| match abort(repository, &back) {
        Ok(()) => format!("{error}; the branch and files were put back as they were before the fold"),
        Err(again) => format!("{error}; putting the branch back also failed ({again}): reset it to {} by hand", fold.original_head),
    })?;
    let plan = Plan { onto: folded, picks: fold.rest.clone(), original_head: fold.original_head.clone() };
    let step = apply(repository, &plan, 0, false).map_err(|error| match abort(repository, &plan) {
        Ok(()) => format!("{error}; the branch and files were put back as they were before the fold"),
        Err(again) => format!("{error}; putting the branch back also failed ({again}): reset it to {} by hand", fold.original_head),
    })?;
    Ok((step, plan))
}
