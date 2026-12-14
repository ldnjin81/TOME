// Mirrors tome-core's models (crates/tome-core/src/model.rs).

export interface ChangedFile {
  path: string;
  /** A directory entry (status lists directories too). */
  directory: boolean;
  action: string;
  staged: boolean;
  /** Part of a merge conflict (true until the merge is committed). */
  conflict: boolean;
  /** The conflict is not settled yet. */
  unresolved: boolean;
  /** How it was settled: mine, theirs, auto, edited; empty otherwise. */
  resolution: string;
}

export interface Status {
  branch_id: string;
  branch_name: string;
  revision: string;
  revision_number: number;
  remote_number: number;
  local_ahead: boolean;
  remote_ahead: boolean;
  /** The revision being merged in while a merge is in progress; empty otherwise. */
  merging: string;
  files: ChangedFile[];
}

export interface Branch {
  id: string;
  name: string;
  latest: string;
  current: boolean;
  archived: boolean;
  creator: string;
  created: number;
}

export interface Revision {
  id: string;
  number: number;
  parents: string[];
  message: string;
  author: string;
  timestamp: number;
  branch_id: string;
  metadata: [string, unknown][];
}

export interface Overview {
  status: Status;
  branches: Branch[];
  history: Revision[];
  commands: string[];
}

export interface Lock {
  path: string;
  owner: string;
  locked_at: number;
}

export interface ViewChange {
  removed: string[];
  kept: string[];
  restored: string[];
}

/** A command's result with the Lore command lines that do the same. */
export interface Done<T> {
  value: T;
  commands: string[];
}

export interface RemoteRepository {
  id: string;
  name: string;
}

/** Kept between runs in the app config folder (settings.json). */
export interface Settings {
  update_check_disabled?: boolean;
  update_skipped_version?: string;
  language: '' | 'ko' | 'en';
  setup_done: boolean;
  server: string;
  recent: string[];
  offline: boolean;
  /** Who I am to Lore: recorded as the author on a server without authentication. */
  identity: string;
  /** My own custom tools. */
  tools: Tool[];
  /** Working copy root -> fingerprint of the trusted .tome/tools.json (written by the backend). */
  trusted_tools: Record<string, string>;
  /** Programmer (history first) or artist (assets with thumbnails first). */
  mode: 'programmer' | 'artist' | '';
  /** Branch groups (the part before `/`) folded away in the branch list. */
  collapsed_branch_groups: string[];
}

/** A file or folder of the repository tree (tome-core model::TreeEntry). */
export interface TreeEntry {
  path: string;
  folder: boolean;
  size: number;
}

/** A dry-run merge (tome-core model::MergePreview). */
export interface MergePreview {
  files: Array<{ path: string; action: 'add' | 'delete' | 'change'; conflict: boolean; unmergeable: boolean }>;
  conflicts: number;
  /** File types the repository declares unmergeable (Lore 0.15 `unmergeable`), e.g. `uasset`. */
  unmergeable: string[];
}

export interface AuthState {
  server_requires_login: boolean | null;
  status: 'disabled' | 'required' | 'authenticated' | 'expired' | 'error';
  user: { id: string; name: string } | null;
  expires: number;
  /** Lore 0.13: a stored refresh token can renew the access token. */
  refreshable: boolean;
  /** Lore 0.13: when the refresh token stops working (ms), 0 if unknown. */
  refresh_expires: number;
  /** Lore 0.13: the login still works or can be renewed; null when Lore does not say. */
  session_valid: boolean | null;
  detail: string;
  login_in_progress: boolean;
}

/** A working-copy delete or move (src-tauri InstanceReport). */
export interface InstanceReport {
  is_swfs: boolean;
  phases: Array<'deregistering' | 'unmounting' | 'deleting_files'>;
  path: string;
}

/** Custom tools (crates/tome-core/src/tools.rs). */
export type ToolContext = 'repository' | 'file' | 'revision';
export type RunMode = 'capture' | 'terminal' | 'detached';

export interface Tool {
  id: string;
  name: string;
  program: string;
  args: string;
  cwd: string;
  contexts: ToolContext[];
  run: RunMode;
  prompt: string;
  confirm: boolean;
  refresh: boolean;
}

export interface ToolSet {
  personal: Tool[];
  project: Tool[];
  project_error: string;
  project_trusted: boolean;
}

export interface ToolSelection {
  files: string[];
  revision: string;
  revision_number: number;
  branch: string;
  answer: string;
}

export interface ToolOutput {
  command: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
}

/** A line inside one graph row (crates/tome-core/src/graph.rs). */
export interface Segment {
  from_lane: number;
  from: 'top' | 'mid';
  to_lane: number;
  to: 'mid' | 'bottom';
  /** The revision the line leads down to. */
  target: string;
}

export interface GraphRow {
  revision: Revision;
  lane: number;
  width: number;
  segments: Segment[];
  /** Parents not loaded (the first one is the first parent). */
  missing: string[];
}

export interface Graph {
  rows: GraphRow[];
  /** Branches whose history could not be read in full. */
  incomplete: string[];
  /** Why only this working copy's branches are shown (the server's could not be read); '' otherwise. */
  remote_error: string;
}

/** Diffs (crates/tome-core/src/model.rs). */
export interface DiffFile {
  path: string;
  action: string;
  directory: boolean;
}

export interface FilePatch {
  path: string;
  action: string;
  patch: string;
  binary: boolean;
}

export interface RevisionChanges {
  files: DiffFile[];
  patches: FilePatch[];
  first_revision: boolean;
}

export interface BranchState {
  status: Status;
  branches: Branch[];
}

/** restore_branch의 결과: 복원은 됐고, 전환을 못 했으면 switch_error에 까닭이 있다. */
export interface Restored {
  state: BranchState;
  switch_error: string | null;
}

export type Resolution = 'mine' | 'theirs' | 'edited';

/** A push notification from the server (crates/tome-core/src/notify.rs). */
export interface LoreNotification {
  kind: string;
  data: Record<string, unknown>;
}

/** One revision of a file's history. */
/** Lines attributed to the revision that last changed them (`lore file audit`). */
export interface AuditRange {
  revision: string;
  first: number;
  last: number;
  outcome: string;
}

export interface FileAudit {
  lines: string[];
  ranges: AuditRange[];
}

export interface FileRevision {
  revision: Revision;
  path: string;
  size: number;
}

/** Long operations run by a worker process (crates/tome-core/src/ops.rs). */
export type JobOp =
  | { op: 'clone'; path: string; url: string; view: string; offline_ready: boolean; max_size?: number }
  | { op: 'sync'; path: string }
  | { op: 'push'; path: string; branch: string };

export interface JobProgress {
  phase: string;
  done: number;
  total: number;
  bytes: number;
  bytes_total: number;
}

export interface JobEvent {
  id: number;
  progress: JobProgress | null;
  done: [number, string] | null;
  cancelled: boolean;
}

/** An Unreal package on disk (artist mode). */
export interface Asset {
  name: string;
  /** Relative to the working copy, `/`-separated. */
  path: string;
  /** The lower-case extension: `uasset`, `umap`, or a source image or sound (png, wav, …). */
  kind: string;
  size: number;
  modified: number;
}

export interface AssetListing {
  folder: string;
  folders: { name: string; path: string }[];
  assets: Asset[];
}

/** A package's class and saved thumbnail; class is empty when the package has no thumbnail table. */
export interface AssetPreview {
  path: string;
  class: string;
  /** A `data:` URL, when an image is saved. */
  image: string | null;
  width: number;
  height: number;
}

/** My stack against the server (restack). */
export interface StackInfo {
  /** My revisions the server does not have, newest first. */
  drafts: Revision[];
  /** Where the stack leaves the server's history. */
  fork: Revision | null;
  /** Server revisions after the fork that I do not have, newest first. */
  incoming: Revision[];
  remote_head: string;
}

export interface Pick {
  id: string;
  message: string;
}

export interface RestackPlan {
  onto: string;
  /** Oldest first. */
  picks: Pick[];
  original_head: string;
}

export interface RestackRisk {
  path: string;
  binary: boolean;
}

export interface PickPreview {
  id: string;
  message: string;
  files: string[];
  risks: RestackRisk[];
  /** [path, owner] locked by someone else. */
  locked: [string, string][];
  /** A merge revision: moved, it becomes an ordinary revision (the merge link is lost). */
  merge: boolean;
}

export interface RestackPreview {
  picks: PickPreview[];
  base_changes: string[];
}

export type RestackStep = { state: 'done'; head: string; skipped: string[] };

export interface RestackOutcome {
  step: RestackStep;
  status: Status;
}

