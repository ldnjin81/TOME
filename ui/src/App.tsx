import { t, setLanguage, useLanguage, getLocale } from './i18n';
import Rail from './Rail';
import Compose from './Compose';
import { RevertDialog } from './RevertDialog';
import { BlockedDialog, blockedByLocalChanges } from './BlockedDialog';
import ReadsPanel from './ReadsPanel';
import { fileKind } from './fileKind';
import Palette, { type PaletteItem } from './Palette';
import { BranchMenu, RepoMenu } from './HeadMenus';
import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Asset, AssetPreview, ChangedFile, RestackOutcome, RestackPlan, StackInfo, JobEvent, JobOp, JobProgress, LoreNotification, AuthState, BranchState, Restored, DiffFile, FilePatch, Resolution, RevisionChanges, Branch, Done, Graph, Lock, Overview, Revision, Settings, Status, Tool, ToolContext, ToolOutput, ToolSelection, ToolSet, ViewChange } from './types';
import { ContextMenu, OutputPanel, RunDialog, ToolManager, ToolMenu, toolsFor, type ToolEntry } from './Tools';
import Changes from './Changes';
import Updater from './Updater';
import LockBoard from './LockBoard';
import SetupDialog from './SetupDialog';
import BranchExplorer from './BranchExplorer';
import type { ExplorerLayout } from './branchExplorerLogic';
import Smartlog, { Avatar, isDraft, type RestackRequest } from './Smartlog';
import { FoldDialog, RestackDialog } from './Restack';
import type { FoldRequest } from './stackLogic';
import { explainError, needsLogin } from './errors';
import AuthPanel, { AuthDialog } from './AuthPanel';
import ViewDialog, { PRESETS } from './ViewDialog';
import { viewSummary } from './viewLogic';
import { joinUnder, nestedRootOf } from './nestedLogic';
import { archivedOf, lastRevisionOf, switchAction } from './branchExplorerLogic';
import InstanceDialog from './InstanceDialog';
import Toasts, { type Toast } from './Toasts';
import FileHistory from './FileHistory';
import JobPanel from './JobPanel';
import { MergeDialog, NewBranchDialog } from './BranchDialogs';
import { ACTION_MARK, DiffDialog, countLines } from './DiffView';
import Assets, { AssetDetails, assetMarks } from './Assets';
import { orderBranches } from './branchLogic';
import { mergeRefreshed, refreshDue } from './focusRefresh';
import { open as pickApp } from '@tauri-apps/plugin-dialog';

type Tab = 'branches' | 'history' | 'assets' | 'changes' | 'locks';

/** Before settings.json, the last working copy was kept here. */
const LEGACY_KEY = 'tome.lastRepository';
const RECENT_MAX = 8;

function shortHash(hash: string) {
  return hash.slice(0, 8);
}

function formatTime(ms: number) {
  if (!ms) return '';
  const date = new Date(ms);
  return date.toLocaleString(getLocale(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** A tone for a file's kind, from its extension (the small badge in the details' file list). */
export default function App() {
  useLanguage();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [setup, setSetup] = useState(false);
  const [updateSettings, setUpdateSettings] = useState(false);
  const [login, setLogin] = useState(false);
  const [path, setPath] = useState('');
  const [offline, setOffline] = useState(true);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [instance, setInstance] = useState(false);
  const [history, setHistory] = useState<Revision[]>([]);
  const [branchName, setBranchName] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [commands, setCommands] = useState<string[]>([]);
  const [tab, setTab] = useState<Tab>('history');
  const [logMode, setLogMode] = useState<'stack' | 'all' | 'team'>('stack');
  const [locks, setLocks] = useState<Lock[]>([]);
  const [explorer, setExplorer] = useState<ExplorerLayout | null>(null);
  /** 복원 중인 보관 브랜치 id. */
  const [restoring, setRestoring] = useState<string | null>(null);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [toolSet, setToolSet] = useState<ToolSet | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; title: string; context: ToolContext; selection: ToolSelection } | null>(null);
  const [pending, setPending] = useState<{ entry: ToolEntry; selection: ToolSelection } | null>(null);
  const [toolRun, setToolRun] = useState<{ name: string; running: boolean; output: ToolOutput | null; error: string } | null>(null);
  const [managing, setManaging] = useState(false);
  const [palette, setPalette] = useState(false);
  const [revertOf, setRevertOf] = useState<Revision | null>(null);
  const [pickOf, setPickOf] = useState<Revision | null>(null);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [newBranch, setNewBranch] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  /** The running clone / sync / push (one at a time). */
  const [job, setJob] = useState<{ id: number; label: string; progress: JobProgress | null; cancelling: boolean } | null>(null);
  const jobDone = useRef<Map<number, (ok: boolean, error: string, cancelled: boolean) => void>>(new Map());
  /** Live notifications: 'on', or why they are off. */
  const [watch, setWatch] = useState<{ on: boolean; reason: string } | null>(null);
  const [mergeFrom, setMergeFrom] = useState<string | null>(null);
  /** "f → main" for the merge this window started; a merge found on open shows its revision. */
  const [mergeLabel, setMergeLabel] = useState('');
  const [changes, setChanges] = useState<{ id: string; data: RevisionChanges | null; error: string } | null>(null);
  /** A sync or switch that local changes blocked: the files and how to run it again. */
  const [blocked, setBlocked] = useState<{ action: string; files: ChangedFile[]; retry: () => void } | null>(null);
  const [diff, setDiff] = useState<{ title: string; files: DiffFile[]; patches: FilePatch[]; initial: string; note?: string; reload?: (ignoreWhitespace: boolean) => Promise<FilePatch[]> } | null>(null);
  const [view, setView] = useState<{ lines: string[]; result: ViewChange | null } | null>(null);
  /** 툴바 View 알약에 보이는 현재 작업본의 `.lore/view` 규칙(못 읽었으면 null). */
  const [viewLines, setViewLines] = useState<string[] | null>(null);
  /** 변경 목록의 경로가 놓인 중첩 저장소의 루트들(작업본 기준 상대 경로). */
  const [nested, setNested] = useState<string[]>([]);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [previews, setPreviews] = useState<Record<string, AssetPreview>>({});
  const [stackInfo, setStackInfo] = useState<StackInfo | null>(null);
  const [restackReq, setRestackReq] = useState<RestackRequest | null>(null);
  const [foldReq, setFoldReq] = useState<FoldRequest | null>(null);

  async function saveSettings(next: Settings) {
    setLanguage(next.language ?? '');
    setSettings(next);
    await invoke('save_settings', { settings: next }).catch((e) => setError(t("설정 저장 실패: {p0}", { p0: e })));
  }

  /** Runs a command that returns a Done<T>; shows its Lore commands and any error. */
  /** `blocked`: a sync or switch; when local changes refuse it, show them instead of the error. */
  async function run<T>(command: string, args: Record<string, unknown>, apply: (value: T) => void, blocked?: { action: string; retry: () => void }): Promise<boolean> {
    setBusy(true);
    setError('');
    try {
      const done = await invoke<Done<T>>(command, { path: path.trim(), ...args });
      apply(done.value);
      setCommands(done.commands);
      return true;
    } catch (e) {
      if (blocked && blockedByLocalChanges(String(e))) void showBlocked(blocked.action, blocked.retry);
      else setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Lists the local changes that blocked `action` (Lore Desktop 0.15.1), with a reset-and-retry. */
  async function showBlocked(action: string, retry: () => void) {
    const done = await invoke<Done<Status>>('working_status', { path: path.trim(), offline: true }).catch(() => null);
    if (done) setStatus(done.value);
    setBlocked({ action, files: done?.value.files ?? [], retry });
  }

  async function open(target = path, readOffline = offline, base = settings) {
    const where = target.trim();
    if (!where) return;
    setPath(where);
    setBusy(true);
    setError('');
    try {
      const result = await invoke<Overview>('open_repository', { path: where, offline: readOffline });
      setOverview(result);
      setGraph(null);
      setExplorer(null);
      void loadTools(where);
      void refreshLocksQuietly(result.status.branch_name, where);
      setWatch(null);
      invoke('watch_repository', { path: where }).then(
        () => setWatch({ on: true, reason: '' }),
        (e) => setWatch({ on: false, reason: String(e) }),
      );
      invoke<AuthState>('auth_state', { path: where }).then(setAuth, () => setAuth(null));
      invoke<string[]>('read_view', { path: where }).then(setViewLines, () => setViewLines(null));
      setHistory(result.history);
      setBranchName(result.status.branch_name);
      setSelected(result.history[0]?.id ?? null);
      setCommands(result.commands);
      setTab(base?.mode === 'artist' ? 'assets' : 'history');
      setAsset(null);
      setPreviews({});
      setStackInfo(null);
      void loadStack(where);
      setLogMode('stack');
      if (base) {
        const recent = [where, ...base.recent.filter((p) => p !== where)].slice(0, RECENT_MAX);
        void saveSettings({ ...base, recent, offline: readOffline });
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void (async () => {
      const loaded = await invoke<Settings>('load_settings').catch(() => null);
      const base: Settings = loaded ?? { setup_done: false, server: '', recent: [], offline: true, identity: '', tools: [], trusted_tools: {}, mode: '', collapsed_branch_groups: [], language: '' };
      setLanguage(base.language ?? '');
      let legacy: string | null = null;
      try {
        legacy = localStorage.getItem(LEGACY_KEY);
      } catch {
        // no storage: nothing to migrate
      }
      // Moved into settings once, then dropped: kept, it came back first on every start.
      if (legacy) {
        if (!base.recent.includes(legacy)) base.recent = [...base.recent, legacy].slice(0, RECENT_MAX);
        void saveSettings(base);
        try {
          localStorage.removeItem(LEGACY_KEY);
        } catch {
          // no storage
        }
      }
      setSettings(base);
      setOffline(base.offline);
      void loadTools('');
      if (!base.setup_done) setSetup(true);
      else if (base.recent[0]) void open(base.recent[0], base.offline, base);
    })();
    // Load settings once at start.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The lock board for marks on changed files; quiet: errors (offline server) are ignored. */
  async function refreshLocksQuietly(branch: string, where = path) {
    try {
      const done = await invoke<Done<Lock[]>>('lock_board', { path: where.trim(), branch });
      setLocks(done.value);
    } catch {
      // no server: no marks
    }
  }

  function addToast(text: string, tone: Toast['tone']) {
    setToasts((list) => [...list, { id: Date.now() + Math.random(), text, tone }]);
  }

  // Progress and the end of jobs.
  useEffect(() => {
    const stop = listen<JobEvent>('lore-job', (event) => {
      const e = event.payload;
      if (e.progress) {
        setJob((j) => (j && j.id === e.id ? { ...j, progress: e.progress } : j));
      }
      if (e.done) {
        setJob((j) => (j && j.id === e.id ? null : j));
        const [status, message] = e.done;
        jobDone.current.get(e.id)?.(status === 0, message, e.cancelled);
        jobDone.current.delete(e.id);
      }
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  /** Starts a long operation; `then` runs when it ends (not when cancelled). */
  async function startJob(op: JobOp, label: string, then: () => void) {
    if (job) {
      setError(t("다른 작업이 진행 중입니다. 끝나거나 취소한 뒤에 하세요."));
      return;
    }
    setError('');
    try {
      const id = await invoke<number>('start_job', { op });
      setJob({ id, label, progress: null, cancelling: false });
      jobDone.current.set(id, (ok, message, cancelled) => {
        if (cancelled) addToast(t("{p0} 취소함{p1}", { p0: label, p1: op.op === 'clone' ? t(' (받던 폴더는 지웠습니다)') : t(' (다시 실행하면 이어서 진행합니다)') }), 'info');
        else if (ok) {
          addToast(t("{p0} 완료", { p0: label }), 'push');
          then();
        } else if (op.op === 'sync' && blockedByLocalChanges(message)) {
          void showBlocked(label, () => syncJob());
        } else if (/diverged/i.test(message)) {
          setError(t("{p0} 실패: 서버에 새 리비전이 있습니다. Smartlog의 내 스택에서 restack(위로 옮기기)하거나 병합해서 받은 뒤 다시 push하세요.", { p0: label }));
          void loadStack();
        } else setError(t("{p0} 실패: {p1}", { p0: label, p1: message }));
      });
    } catch (e) {
      setError(String(e));
    }
  }

  function cancelJob() {
    if (!job) return;
    setJob({ ...job, cancelling: true });
    invoke('cancel_job', { id: job.id }).catch((e) => setError(String(e)));
  }

  function syncJob() {
    const where = path.trim();
    void startJob({ op: 'sync', path: where }, t("동기화"), () => {
      invoke<Done<Status>>('working_status', { path: where, offline: false }).then((d) => void refreshHistory(d.value), (e) => setError(String(e)));
    });
  }

  function pushJob(branch: string) {
    const where = path.trim();
    void startJob({ op: 'push', path: where, branch }, `${branch} push`, () => {
      invoke<Done<Status>>('working_status', { path: where, offline: false, quiet: true }).then((d) => void refreshHistory(d.value), () => {});
    });
  }

  async function commitThen(message: string, push: boolean) {
    // The commit is quick and local; a push after it runs as a job with progress.
    const ok = await run<Status>('commit', { message, push: false }, (s) => void refreshHistory(s));
    if (ok && push && overview) pushJob(overview.status.branch_name);
    return ok;
  }

  // Notifications from the server for the open working copy.
  const latest = useRef({ path, branchName: '', branches: [] as Branch[], graphLoaded: false });
  latest.current = { path, branchName: overview?.status.branch_name ?? '', branches: overview?.branches ?? [], graphLoaded: !!graph };
  useEffect(() => {
    const stop = listen<LoreNotification>('lore-notification', (event) => {
      const n = event.payload;
      const { path: where, branchName: current, branches: known } = latest.current;
      const paths = Array.isArray(n.data.paths) ? (n.data.paths as string[]) : [];
      const who = typeof n.data.userId === 'string' && n.data.userId !== '<unknown>' ? ` · ${n.data.userId}` : '';
      const branchName = known.find((b) => b.id === n.data.branch)?.name ?? '';
      if (n.kind === 'resourceLocked' || n.kind === 'resourceUnlocked') {
        addToast(t("{p0}: {p1}{p2}", { p0: n.kind === 'resourceLocked' ? t('잠금@@알림') : t('잠금 해제@@알림'), p1: paths.join(', '), p2: who }), n.kind === 'resourceLocked' ? 'lock' : 'unlock');
        if (current) void refreshLocksQuietly(current, where);
      } else if (n.kind === 'branchPushed') {
        addToast(t("{p0}에 새 리비전 r{p1} push{p2}", { p0: branchName || t('브랜치'), p1: String(n.data.revisionNumber ?? ''), p2: who }), 'push');
        invoke<Done<Status>>('working_status', { path: where.trim(), offline: false, quiet: true }).then((d) => setStatus(d.value), () => {});
        void loadStack(where);
        if (latest.current.graphLoaded) void loadGraph(where);
      } else {
        addToast(t("{p0}{p1}", { p0: n.kind === 'branchCreated' ? t('브랜치 생성') : n.kind === 'branchDeleted' ? t('브랜치 삭제') : n.kind, p1: branchName ? `: ${branchName}` : '' }), 'info');
      }
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
    // Subscribed once; the handler reads the latest state through the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Files change outside TOME (the editor, the command line): read the working copy again when
  // the window comes back. Quiet, offline, and skipped while TOME or another program is at work.
  const shown = useRef({ path, status: overview?.status ?? null, working: false, refreshHistory });
  useEffect(() => {
    shown.current = { path, status: overview?.status ?? null, working: busy || !!job || !!toolRun?.running, refreshHistory };
  });
  useEffect(() => {
    let last: { ended: number; took: number } | null = null;
    let reading = false;
    const refresh = async () => {
      const before = shown.current;
      if (!before.status || before.working || reading || !refreshDue(Date.now(), last)) return;
      reading = true;
      const started = Date.now();
      try {
        const { value } = await invoke<Done<Status>>('working_status', { path: before.path.trim(), offline: true, quiet: true });
        const now = shown.current;
        // Something else changed the screen meanwhile: what it shows is newer.
        if (now.working || now.path !== before.path || now.status !== before.status) return;
        const merged = mergeRefreshed(before.status, value);
        if (merged.kind === 'files') setStatus(merged.status);
        if (merged.kind === 'history') await now.refreshHistory(merged.status);
      } catch {
        // another program is using the working copy: the next return reads it
      } finally {
        last = { ended: Date.now(), took: Date.now() - started };
        reading = false;
      }
    };
    const stop = listen('tauri://focus', () => void refresh());
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, []);

  async function loadTools(where = path) {
    try {
      setToolSet(await invoke<ToolSet>('list_tools', { path: where.trim() }));
    } catch (e) {
      setError(String(e));
    }
  }

  /** Settings as the backend has them (trust is written there, never by the page). */
  async function reloadSettings() {
    const loaded = await invoke<Settings>('load_settings').catch(() => null);
    if (loaded) setSettings(loaded);
    return loaded;
  }

  function selectionFor(partial: Partial<ToolSelection>): ToolSelection {
    return { files: [], revision: '', revision_number: 0, branch: overview?.status.branch_name ?? '', answer: '', ...partial };
  }

  function openMenu(e: React.MouseEvent, context: ToolContext, title: string, selection: ToolSelection) {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, title, context, selection });
  }

  function startTool(entry: ToolEntry, selection: ToolSelection) {
    if (entry.tool.prompt || entry.tool.confirm) setPending({ entry, selection });
    else void runTool(entry, selection);
  }

  async function runTool(entry: ToolEntry, selection: ToolSelection) {
    const tool = entry.tool;
    setToolRun({ name: tool.name, running: true, output: null, error: '' });
    try {
      const output = await invoke<ToolOutput>('run_tool', { path: path.trim(), project: entry.project, id: tool.id, selection });
      setToolRun({ name: tool.name, running: false, output, error: '' });
      setCommands([output.command]);
      if (tool.refresh) void run<Status>('working_status', { offline: true }, setStatus);
    } catch (e) {
      setToolRun({ name: tool.name, running: false, output: null, error: String(e) });
    }
  }

  async function savePersonalTools(tools: Tool[]) {
    const current = (await reloadSettings()) ?? settings;
    if (!current) return;
    await saveSettings({ ...current, tools });
    await loadTools();
  }

  async function saveProjectTools(tools: Tool[]) {
    await invoke('save_project_tools', { path: path.trim(), tools });
    await reloadSettings();
    await loadTools();
  }

  async function trustProjectTools() {
    try {
      await invoke('trust_project_tools', { path: path.trim() });
      await reloadSettings();
      await loadTools();
    } catch (e) {
      setError(String(e));
    }
  }

  /** Every branch in lanes; loaded when the full graph is first shown, and after changes. */
  async function loadGraph(where = path) {
    setGraphLoading(true);
    try {
      const done = await invoke<Done<Graph>>('graph', { path: where.trim(), offline });
      setGraph(done.value);
      setCommands(done.commands);
    } catch (e) {
      setError(String(e));
    } finally {
      setGraphLoading(false);
    }
  }

  function showMode(mode: 'stack' | 'all' | 'team') {
    setLogMode(mode);
    if (mode !== 'stack' && !graph && !graphLoading) void loadGraph();
  }

  /** A branch in the list: show the full graph with its latest revision selected. */
  function showBranch(branch: Branch) {
    if (!overview) return;
    setTab('history');
    setBranchName(branch.name);
    setSelected(branch.latest);
    showMode('all');
    requestAnimationFrame(() => document.querySelector('.grow.active')?.scrollIntoView({ block: 'center' }));
  }

  const setStatus = (status: Status) => setOverview((o) => (o ? { ...o, status } : o));

  /** After a commit, push or sync: new status, and the current branch's history again. */
  /** My stack as the server sees it; quiet: offline, the Smartlog falls back to revision numbers. */
  async function loadStack(where = path) {
    try {
      setStackInfo(await invoke<StackInfo>('stack_info', { path: where.trim() }));
    } catch {
      setStackInfo(null);
    }
  }

  async function refreshHistory(status: Status) {
    setStatus(status);
    void loadStack();
    const revisions = await invoke<Revision[]>('branch_history', { path: path.trim(), branch: status.branch_name, offline: true }).catch(() => null);
    if (revisions) {
      setHistory(revisions);
      setBranchName(status.branch_name);
      setSelected(revisions[0]?.id ?? null);
    }
    if (graph) void loadGraph();
  }

  /** Moves the working copy to `revision` (any branch). */
  async function syncTo(revision: Revision) {
    const blocked = { action: t("r{p0}(으)로 동기화", { p0: String(revision.number) }), retry: () => void syncTo(revision) };
    await run<Status>('sync_to_revision', { revision: revision.id, offline }, (next) => {
      void refreshHistory(next);
      addToast(next.branch_name !== status?.branch_name
        ? t("{p0}의 r{p1}(으)로 동기화했습니다. 최신으로 돌아가려면 받기를 누르세요.", { p0: next.branch_name, p1: String(next.revision_number) })
        : t("r{p0}(으)로 동기화했습니다. 최신으로 돌아가려면 받기를 누르세요.", { p0: String(next.revision_number) }), 'info');
    }, blocked);
  }

  function showTab(next: Tab) {
    setTab(next);
    if (!overview) return;
    if (next === 'changes') void run<Status>('working_status', { offline: true }, setStatus);
    if (next === 'locks') void run<Lock[]>('lock_board', { branch: overview.status.branch_name }, setLocks);
    if (next === 'assets') {
      // Fresh marks for the cards, quietly (no busy state, no error for an offline server).
      invoke<Done<Status>>('working_status', { path: path.trim(), offline: true, quiet: true }).then((d) => setStatus(d.value), () => {});
      void refreshLocksQuietly(overview.status.branch_name);
    }
  }

  function switchMode(mode: 'programmer' | 'artist') {
    if (settings) void saveSettings({ ...settings, mode });
    showTab(mode === 'artist' ? 'assets' : 'history');
  }

  async function openView() {
    try {
      const lines = await invoke<string[]>('read_view', { path: path.trim() });
      setViewLines(lines);
      setView({ lines, result: null });
    } catch (e) {
      setError(String(e));
    }
  }

  const revision = useMemo(
    () => history.find((r) => r.id === selected) ?? graph?.rows.find((row) => row.revision.id === selected)?.revision ?? explorer?.nodes.find((n) => n.revision.id === selected)?.revision ?? null,
    [history, graph, explorer, selected],
  );
  const status = overview?.status;
  // Lore lists a branch once per location (local and remote): show each id once.
  const branches = (overview?.branches ?? []).filter((b, i, all) => !b.archived && all.findIndex((o) => o.id === b.id) === i);
  const branchList = useMemo(() => orderBranches(branches, status?.branch_name ?? ''), [branches, status?.branch_name]);
  // 보관 브랜치는 브랜치 탐색기가 "보관 브랜치 표시"로 읽어 온 것만 보인다(마지막 리비전도 거기서 찾는다).
  const archivedBranches = useMemo(() => archivedOf(explorer?.lanes ?? []), [explorer]);
  const changedCount = status ? status.files.filter((f) => !f.directory).length : 0;
  const screenTabs: [Tab, string][] = [
    ['history', 'Smartlog'],
    ['assets', t("에셋")],
    ['branches', t("브랜치")],
    ['changes', t("변경")],
    ['locks', t("잠금")],
  ];
  const marks = useMemo(() => assetMarks(status?.files ?? [], locks), [status, locks]);
  const viewPill = viewLines && viewSummary(viewLines, PRESETS);

  // 변경 목록의 경로 중 중첩 저장소 안에 있는 것(탐지는 백엔드에서 .lore 폴더로 한다).
  const statusPaths = useMemo(() => (status?.files ?? []).map((f) => f.path), [status]);
  useEffect(() => {
    const where = path.trim();
    if (!where || !statusPaths.length) {
      setNested([]);
      return;
    }
    let cancelled = false;
    invoke<string[]>('nested_repositories', { path: where, paths: statusPaths }).then((roots) => { if (!cancelled) setNested(roots); }, () => { if (!cancelled) setNested([]); });
    return () => { cancelled = true; };
    // 경로 입력란을 고칠 때마다가 아니라 작업본 상태가 바뀔 때 다시 확인한다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusPaths]);

  // The selected revision's changed files and diffs, loaded when it is selected.
  useEffect(() => {
    if (!revision || !overview) return;
    if (changes?.id === revision.id) return;
    setChanges({ id: revision.id, data: null, error: '' });
    invoke<RevisionChanges>('revision_changes', { path: path.trim(), revision: revision.id, parent: revision.parents[0] ?? '', offline })
      .then((data) => setChanges((c) => (c?.id === revision.id ? { id: revision.id, data, error: '' } : c)))
      .catch((e) => setChanges((c) => (c?.id === revision.id ? { id: revision.id, data: null, error: String(e) } : c)));
    // Reload only when the selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision?.id, overview]);

  /** After a branch is created or switched: everything shown depends on the branch. */
  async function afterBranchChange() {
    await open(path, offline);
  }

  async function createBranch(name: string, switchTo: boolean) {
    setNewBranch(false);
    await run<BranchState>('create_branch', { name, switch: switchTo }, () => void afterBranchChange());
  }

  async function switchTo(name: string) {
    await run<BranchState>('switch_branch', { name }, () => void afterBranchChange(), { action: t("{name}(으)로 전환", { name }), retry: () => void switchTo(name) });
  }

  /** 브랜치 탐색기에서 더블클릭한 브랜치로 전환한다(브랜치 목록의 "전환"과 같은 경로). 보관 브랜치는 복원한 뒤 전환한다. */
  function switchFromExplorer(branch: Branch) {
    const action = switchAction(branch, status?.branch_name ?? '', !!status?.merging, busy);
    if (action === 'restore') void restoreBranch(branch, true);
    else if (action === 'merging') addToast(t('병합 중에는 브랜치를 전환할 수 없습니다'), 'info');
    else if (action === 'switch') void switchTo(branch.name);
  }

  /** 보관 브랜치를 원래 id·이름·기록으로 되살린다(서버에도 push). `switchAfter`면 이어서 그 브랜치로 전환한다. */
  async function restoreBranch(branch: Branch, switchAfter: boolean) {
    if (busy) return;
    // 탐색기가 읽은 범위에 마지막 리비전이 없으면 비워 보낸다: 백엔드가 `branch latest list`로 구한다.
    const revision = lastRevisionOf(branch.id, explorer?.nodes ?? []) || null;
    setRestoring(branch.id);
    addToast(t('{name} 브랜치를 복원하는 중…', { name: branch.name }), 'info');
    const ok = await run<Restored>('restore_branch', { id: branch.id, name: branch.name, revision, switch: switchAfter }, (done) => {
      if (done.switch_error) addToast(t('{name} 브랜치를 복원했지만 전환하지 못했습니다: {reason}', { name: branch.name, reason: explainError(done.switch_error) }), 'info');
      else addToast(switchAfter ? t('{name} 브랜치를 복원하고 전환했습니다', { name: branch.name }) : t('{name} 브랜치를 복원했습니다', { name: branch.name }), 'push');
      void afterBranchChange();
    });
    setRestoring(null);
    if (!ok) addToast(t('{name} 브랜치를 복원하지 못했습니다', { name: branch.name }), 'info');
  }

  /** 작업본 안의 중첩 저장소를 TOME에서 저장소로 연다(경로 입력 후 "열기"와 같은 경로). */
  function openNested(root: string) {
    void open(joinUnder(path.trim(), root));
  }

  async function mergeBranch(from: string, message: string) {
    setMergeFrom(null);
    const into = overview?.status.branch_name ?? '';
    await run<Status>('merge_branch', { from, message }, (status) => {
      if (status.merging) {
        // Conflicts: settle them in the changes tab, then commit.
        setMergeLabel(`${from} → ${into}`);
        setStatus(status);
        setTab('changes');
      } else {
        setMergeLabel('');
        void refreshHistory(status);
      }
    });
  }

  function resolve(paths: string[], how: Resolution | null) {
    void run<Status>('resolve_conflicts', { paths, how }, setStatus);
  }

  function abortMerge() {
    void run<Status>('abort_merge', {}, (status) => {
      setMergeLabel('');
      void refreshHistory(status);
    });
  }

  /** After a restack or fold: refresh everything. */
  function restackDone(outcome: RestackOutcome) {
    setStatus(outcome.status);
    const step = outcome.step;
    const skipped = step.skipped.length ? t(" · {p0}개는 새 베이스에 이미 있어 뺐습니다", { p0: step.skipped.length }) : '';
    addToast(t("Restack 완료{p0} · 이제 push할 수 있습니다", { p0: skipped }), 'push');
    void refreshHistory(outcome.status);
  }

  /** A restack call that failed (a conflict included): the backend put the branch back when it
   * could, so show that plainly and read the working copy again. */
  async function restackCall(command: string, args: Record<string, unknown>) {
    const ok = await run<RestackOutcome>(command, args, restackDone);
    if (ok) return;
    setError((e) => (/put back as they were/.test(e) ? t("restack 중 오류가 나서 시작 전 상태로 되돌렸습니다. ({p0})", { p0: e.split(';')[0] }) : e));
    invoke<Done<Status>>('working_status', { path: path.trim(), offline: true, quiet: true }).then((d) => void refreshHistory(d.value), () => {});
  }

  function startRestack(plan: RestackPlan) {
    setRestackReq(null);
    void restackCall('restack_start', { plan });
  }

  async function showWorkingDiff(file: string) {
    try {
      const load = (ignoreWhitespace: boolean) => invoke<FilePatch[]>('working_patches', { path: path.trim(), files: [file], ignoreWhitespace });
      const patches = await load(localStorage.getItem('tome.diff.ignoreWhitespace') === '1');
      setDiff({ title: t("미커밋 변경"), files: [{ path: file, action: 'modify', directory: false }], patches, initial: file, reload: load });
    } catch (e) {
      setError(String(e));
    }
  }

  /** 고른 프로그램으로 연다. 윈도우는 시스템 창이 묻고, 맥은 여기서 앱을 고른다. */
  async function openWith(file: string) {
    setError('');
    try {
      let app = '';
      if (/Mac/.test(navigator.userAgent)) {
        const picked = await pickApp({ title: t("이 파일을 열 앱"), defaultPath: '/Applications', filters: [{ name: t("앱"), extensions: ['app'] }] });
        if (typeof picked !== 'string') return;
        app = picked;
      }
      await invoke('open_file_with', { path: path.trim(), file, app });
    } catch (e) {
      setError(String(e));
    }
  }

  /** 파일 하나를 우클릭했을 때 사용자 도구 위에 붙는 동작. */
  function fileActions(file: string) {
    const actions = [
      { label: t("파일 기록"), run: () => setHistoryOf(file) },
      { label: /Mac/.test(navigator.userAgent) ? t("Finder에서 보기") : t("탐색기에서 보기"), run: () => { setError(''); invoke('reveal_file', { path: path.trim(), file }).catch((e) => setError(String(e))); } },
    ];
    const entry = status?.files.find((f) => f.path === file);
    if (entry?.action !== 'delete' && !entry?.directory) {
      actions.unshift({ label: t("열기@@파일"), run: () => { setError(''); invoke('open_file', { path: path.trim(), file }).catch((e) => setError(String(e))); } });
      if (!/Linux/.test(navigator.userAgent)) actions.splice(1, 0, { label: t("연결 프로그램…"), run: () => void openWith(file) });
    }
    // 아직 추적하지 않는 새 파일만: 추적 중인 파일은 무시 목록에 넣어도 계속 추적된다.
    if (entry && entry.action === 'add' && !entry.staged) {
      actions.push({ label: t("무시 목록에 추가(.loreignore)"), run: () => void run<boolean>('add_to_ignore', { file }, (added) => {
        if (!added) setError(t("이미 .loreignore에 있습니다: {file}", { file }));
        void run<Status>('working_status', { offline: true }, setStatus);
      }) });
    }
    const root = nestedRootOf(file, nested);
    if (root) actions.unshift({ label: t('저장소로 열기'), run: () => openNested(root) });
    return actions;
  }

  // Ctrl K (⌘K) opens the finder from anywhere.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  function paletteItems(): PaletteItem[] {
    const items: PaletteItem[] = [];
    const command = (id: string, label: string, run: () => void, detail?: string) => items.push({ id: `cmd:${id}`, group: t("명령"), label, detail, run });
    for (const [id, label] of screenTabs) command(`tab-${id}`, t("{name} 화면으로", { name: label }), () => (id === 'history' || id === 'assets' ? switchMode(id === 'assets' ? 'artist' : 'programmer') : showTab(id)));
    if (status) {
      if (!offline && status.remote_ahead) command('sync', t("받기 (sync)"), syncJob, t("서버의 새 리비전을 받습니다(sync)"));
      if (!offline && status.local_ahead) command('push', t("push"), () => pushJob(status.branch_name), status.branch_name);
      command('new-branch', t("+ 새 브랜치"), () => setNewBranch(true));
      command('view', t('View 규칙 편집 (.lore/view)'), () => void openView());
    }
    command('setup', t("설정"), () => setSetup(true));
    command('tools', t("도구 관리…"), () => setManaging(true));
    command('open', t("다른 작업본 열기 · 서버에서 받기…"), () => setSetup(true));
    for (const p of settings?.recent ?? []) if (p !== path) items.push({ id: `repo:${p}`, group: t("작업본"), label: p.split(/[\\/]/).filter(Boolean).pop() ?? p, detail: p, run: () => void open(p) });
    for (const b of branches) {
      items.push({ id: `branch:${b.id}`, group: t("브랜치"), label: b.name, detail: b.name === status?.branch_name ? t("현재") : t("히스토리 보기"), run: () => { showBranch(b); if (tab !== 'history' && tab !== 'branches') switchMode('programmer'); } });
      if (status && b.name !== status.branch_name && !status.merging) items.push({ id: `switch:${b.id}`, group: t("브랜치"), label: t("{p0}로 전환", { p0: b.name }), run: () => void switchTo(b.name) });
    }
    const seen = new Set<string>();
    for (const r of [...history, ...(graph?.rows.map((row) => row.revision) ?? [])]) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      items.push({ id: `rev:${r.id}`, group: t("리비전"), label: `r${r.number} ${r.message.split('\n')[0]}`, detail: `${r.author} · ${r.id.slice(0, 8)}`, run: () => { setSelected(r.id); if (tab !== 'history' && tab !== 'branches') switchMode('programmer'); } });
    }
    const files = new Set<string>();
    for (const f of status?.files ?? []) if (!f.directory) files.add(f.path);
    for (const l of locks) files.add(l.path);
    for (const file of files) {
      const change = status?.files.find((f) => f.path === file);
      items.push({ id: `file:${file}`, group: t("파일"), label: file.split('/').pop() ?? file, detail: `${file}${change ? ` · ${t("변경")}` : ''}`, run: () => (change ? void showWorkingDiff(file) : setHistoryOf(file)) });
      items.push({ id: `history:${file}`, group: t("파일"), label: t("{name} 파일 기록", { name: file.split('/').pop() ?? file }), detail: file, run: () => setHistoryOf(file) });
    }
    return items;
  }

  return (
    <div className="app">
      <Rail tabs={screenTabs} tab={tab} disabled={!overview} onTab={(id) => (id === 'history' || id === 'assets' ? switchMode(id === 'assets' ? 'artist' : 'programmer') : showTab(id))}
        counts={{ changes: changedCount, locks: locks.length }}
        me={auth?.user?.id || settings?.identity || ''} settingsDisabled={!settings || busy} onSettings={() => setSetup(true)}
        mePanel={settings && (
          <section className="me-panel">
            <h2>{t("신원")}</h2>
            <p>{t("나:")} <strong>{auth?.user?.id || settings.identity || t("(없음)")}</strong></p>
            <AuthPanel path={path.trim()} remoteUrl={path.trim() ? '' : settings.server}
              onState={setAuth} onChanged={() => { setError(''); if (path.trim()) void open(); }} />
            <button className="link" onClick={() => setSetup(true)}>{t("바꾸기")}</button>
            {watch && (
              <p className="muted small" title={watch.reason}>
                <span className={watch.on ? 'live-dot on' : 'live-dot'} /> {watch.on ? t("실시간 알림 켜짐") : t("실시간 알림 꺼짐(서버 연결 안 됨)")}
              </p>
            )}
          </section>
        )} />
      <div className="workspace">

      {error && <div className="error" role="alert">{explainError(error)}{' '}
        {needsLogin(error) && <button className="link" onClick={() => setLogin(true)}>{t('로그인')}</button>}
      </div>}
      {status?.merging && (
        <div className="merge-bar" role="status">
          {t("병합 중")} <span className="mono">{mergeLabel || `r${status.merging.slice(0, 8)}`}</span> {t("· 미해결 충돌 {p0}개 ·", { p0: status.files.filter((f) => f.unresolved).length })}{' '}
          <button className="link" onClick={() => showTab('changes')}>
            {t("변경 탭에서 정하기")}
          </button>
        </div>
      )}
      {settings?.setup_done && !settings.identity && auth?.server_requires_login !== true && (
        <div className="warn-bar" role="status">
          {t("신원(내 이름)이 비어 있어 TOME으로 한 커밋의 작성자가 비게 됩니다.")}{' '}
          <button className="link" onClick={() => setSetup(true)}>
            {t("설정하기")}
          </button>
        </div>
      )}

      <main className="panes">

        <section className="pane smartlog">
          <header className="pane-head">
            <RepoMenu path={path} recent={settings?.recent ?? []} disabled={!settings || busy} offline={offline}
              onOffline={(next) => { setOffline(next); if (overview) void open(path, next); }}
              detail={<>
                {settings?.server ? settings.server.replace(/^lore:\/\//, '') : t("서버 없음")}
                {overview && <> · {offline ? t("오프라인") : watch?.on ? <span className="ok">{t("접속됨")}</span> : t("연결 안 됨")}</>}
              </>}
              onOpen={(p) => void open(p)} onSetup={() => setSetup(true)}
              onInstance={overview && !job ? () => setInstance(true) : null} />
            {status && (
              <BranchMenu status={status} top={branchList.top} groups={branchList.groups} archived={archivedBranches}
                current={branchName} busy={busy} offline={offline} restoring={restoring ?? ''}
                onShow={(b) => { showBranch(b); if (tab !== 'history' && tab !== 'branches') switchMode('programmer'); }}
                onSwitch={(name) => void switchTo(name)} onMerge={setMergeFrom} onNew={() => setNewBranch(true)}
                onRestore={(b) => void restoreBranch(b, false)} />
            )}
            <span className="head-spacer" />
            <button className="find-btn" onClick={() => setPalette(true)} disabled={!settings} title={t("찾기")}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
              <span>{t("리비전·파일·명령 찾기")}</span>
              <kbd>{/Mac/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            <button className={viewPill && viewPill.kind !== 'all' ? 'view-pill narrowed' : 'view-pill'} onClick={() => void openView()} disabled={!overview || busy} title={t('View 규칙 편집 (.lore/view)')}>
              {!viewPill ? 'View' : viewPill.kind === 'all' ? t('View: 전체') : viewPill.kind === 'preset' ? t('View: {name}', { name: t(viewPill.name) }) : t('View: 규칙 {count}개', { count: viewPill.count })}
            </button>
            <ToolMenu set={toolSet} disabled={!settings} onRun={(entry) => startTool(entry, selectionFor({}))} onManage={() => setManaging(true)} />
            {status && (
              <button className="sync-btn" onClick={syncJob} disabled={busy || offline || !!job || !status.remote_ahead}
                title={status.remote_ahead ? t("서버의 새 리비전을 받습니다(sync)") : t("받을 새 리비전이 없습니다")}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 4v12M6 10l6 6 6-6M5 20h14" /></svg>
                {t("받기")}
                {status.remote_ahead && status.remote_number > status.revision_number && <span className="count">{status.remote_number - status.revision_number}</span>}
              </button>
            )}
          </header>
          {!overview && (
            <div className="welcome">
              <p>{t("작업본을 열면 내 스택과 히스토리가 여기에 나옵니다.")}</p>
              <button className="primary" onClick={() => setSetup(true)} disabled={!settings}>
                {t("작업본 열기 · 서버에서 받기")}
              </button>
            </div>
          )}
          {tab === 'history' && status && (
            <Smartlog
              status={status}
              history={history}
              stack={stackInfo}
              graph={graph}
              branches={branches}
              selected={selected}
              mode={logMode}
              busy={busy}
              onMode={showMode}
              onSelect={setSelected}
              onCommit={() => showTab('changes')}
              onSync={syncJob}
              me={auth?.user?.id ?? settings?.identity ?? ''}
              onContext={(e, r) => openMenu(e, 'revision', `r${r.number} ${r.message.split('\n')[0]}`, selectionFor({ revision: r.id, revision_number: r.number }))}
              onRestack={setRestackReq}
              onFold={setFoldReq}
            />
          )}
          {tab === 'branches' && status && <BranchExplorer path={path.trim()} offline={offline} status={status} stack={stackInfo} selected={selected} busy={busy} onSelect={setSelected} onData={setExplorer} onNewBranch={() => setNewBranch(true)} onSwitch={switchFromExplorer} restoring={restoring} onRestore={(b) => void restoreBranch(b, false)} onLogin={() => setLogin(true)} />}
          {tab === 'assets' && status && (
            <Assets
              path={path.trim()}
              marks={marks}
              me={auth?.user?.id ?? settings?.identity ?? ''}
              selected={asset}
              previews={previews}
              onPreviews={(list) => setPreviews((p) => ({ ...p, ...Object.fromEntries(list.map((x) => [x.path, x])) }))}
              onSelect={setAsset}
              onContext={(e, files) => openMenu(e, 'file', files.join(', '), selectionFor({ files }))}
              onError={setError}
              onViewChange={() => void invoke<string[]>('read_view', { path: path.trim() }).then(setViewLines, () => {})}
            />
          )}
          {tab === 'changes' && status && (
            <Changes
              status={status}
              busy={busy}
              onRefresh={() => void run<Status>('working_status', { offline: true }, setStatus)}
              onStage={(paths, stage) => void run<Status>('stage_files', { paths, stage }, setStatus)}
              onCommit={commitThen}
              onPush={() => pushJob(status.branch_name)}
              onContext={(e, files) => openMenu(e, 'file', files.join(', '), selectionFor({ files }))}
              onDiff={(file) => void showWorkingDiff(file)}
              mergeLabel={mergeLabel || `r${status.merging.slice(0, 8)}`}
              locked={new Set(locks.map((l) => l.path))}
              onHistory={setHistoryOf}
              nested={nested}
              onOpenNested={openNested}
              onResolve={resolve}
              onAbortMerge={abortMerge}
              root={path.trim()}
              previews={previews}
              onPreviews={(list) => setPreviews((p) => ({ ...p, ...Object.fromEntries(list.map((x) => [x.path, x])) }))}
            />
          )}
          {tab === 'locks' && status && (
            <LockBoard
              branch={status.branch_name}
              me={auth?.user?.id ?? settings?.identity ?? ''}
              locks={locks}
              busy={busy}
              onRefresh={() => void run<Lock[]>('lock_board', { branch: status.branch_name }, setLocks)}
              onLock={(paths, lock) => void run<Lock[]>('lock_files', { branch: status.branch_name, paths, lock }, setLocks)}
              onContext={(e, files) => openMenu(e, 'file', files.join(', '), selectionFor({ files }))}
            />
          )}
        </section>

        <aside className="pane details" aria-label={tab === 'assets' ? t("에셋 상세") : t("리비전 상세")}>
          {tab === 'assets' ? (
            asset && status ? (
              <AssetDetails
                path={path.trim()}
                asset={asset}
                preview={previews[asset.path]}
                marks={marks}
                me={auth?.user?.id ?? settings?.identity ?? ''}
                busy={busy}
                online={watch?.on !== false}
                onLock={(lock) => void run<Lock[]>('lock_files', { branch: status.branch_name, paths: [asset.path], lock }, setLocks)}
                onHistory={() => setHistoryOf(asset.path)}
                onChanges={() => showTab('changes')}
              />
            ) : (
              <p className="muted">{t("에셋을 고르세요")}</p>
            )
          ) : revision ? (
            <>
              <header className="detail-head">
                <h2>{revision.message.split('\n')[0] || t("(메시지 없음)")}</h2>
                <div className="detail-meta">
                  <Avatar name={revision.author} />
                  <span>{revision.author}</span>
                  <span className="muted">{formatTime(revision.timestamp)}</span>
                  {isDraft(revision, status, stackInfo) ? <span className="tag draft-tag">{t("미푸시")}</span> : <span className="tag">public</span>}
                </div>
                {revision.message.includes('\n') && <p className="message-full">{revision.message.slice(revision.message.indexOf('\n') + 1).trim()}</p>}
                {status && !(history.some((r) => r.id === revision.id) && (!branchName || branchName === status.branch_name)) && (
                  <div className="detail-actions">
                    <button className="ghost" onClick={() => setPickOf(revision)} disabled={busy || !!status.merging || changedCount > 0}
                      title={changedCount > 0 ? t("미커밋 변경을 먼저 커밋하거나 되돌리세요") : t("이 리비전의 변경을 {p0}에 새 리비전으로 만듭니다", { p0: status.branch_name })}>
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 3v12" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="6" r="3" /><path d="M18 9a9 9 0 0 1-9 9" /></svg>
                      {t("{p0}에 가져오기", { p0: status.branch_name })}
                    </button>
                    {revision.id !== status.revision && (
                      <button className="ghost" onClick={() => void syncTo(revision)} disabled={busy || !!status.merging}
                        title={t("작업본을 이 리비전으로 옮깁니다. 다른 브랜치의 리비전이면 그 브랜치로 옮겨 갑니다. 미커밋 변경은 그대로 둡니다.")}>
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
                        {t("이 리비전으로 동기화")}
                      </button>
                    )}
                  </div>
                )}
                {status && history.some((r) => r.id === revision.id) && (!branchName || branchName === status.branch_name) && (
                  <div className="detail-actions">
                    <button className="ghost" onClick={() => setRevertOf(revision)} disabled={busy || !!status.merging || changedCount > 0}
                      title={changedCount > 0 ? t("미커밋 변경을 먼저 커밋하거나 되돌리세요") : t("이 리비전의 변경을 없애는 새 리비전을 만듭니다")}>
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></svg>
                      {t("되돌리기")}
                    </button>
                    {revision.id !== status.revision && (
                      <button className="ghost" onClick={() => void syncTo(revision)} disabled={busy || !!status.merging}
                        title={t("작업본을 이 리비전으로 옮깁니다. 다른 브랜치의 리비전이면 그 브랜치로 옮겨 갑니다. 미커밋 변경은 그대로 둡니다.")}>
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
                        {t("이 리비전으로 동기화")}
                      </button>
                    )}
                  </div>
                )}
                <p className="detail-ids mono muted">
                  r{revision.number} · {shortHash(revision.id)} · {t("부모")} {revision.parents.map(shortHash).join(', ') || t("없음")}
                </p>
              </header>
              <section className="rev-files">
                <h3>
                  {t("바뀐 파일")} <span className="muted">{changes?.data ? changes.data.files.length : ''}</span>
                </h3>
                {changes?.error && <p className="error-line">{explainError(changes.error)}</p>}
                {!changes?.data && !changes?.error && <p className="muted">{t("불러오는 중…")}</p>}
                {changes?.data && (
                  <ul>
                    {changes.data.files.map((f) => {
                      const p = changes.data!.patches.find((x) => x.path === f.path);
                      const n = p && !p.binary ? countLines(p.patch) : null;
                      return (
                        <li key={f.path}>
                          <button
                            className="rf"
                            title={f.path}
                            onContextMenu={(e) => openMenu(e, 'file', f.path, selectionFor({ files: [f.path] }))}
                            onClick={() =>
                              setDiff({
                                title: `r${revision.number} ${revision.message.split('\n')[0]}`,
                                files: changes.data!.files,
                                patches: changes.data!.patches,
                                initial: f.path,
                                note: changes.data!.first_revision ? t("첫 리비전은 비교할 이전 리비전이 없어 내용 diff를 보여 주지 않습니다.") : undefined,
                              })
                            }
                          >
                            <span className={`file-kind ${fileKind(f.path)}`} aria-hidden="true">{f.path.split('.').pop()?.slice(0, 4)}</span>
                            <span className="rf-name">
                              <b>{f.path.split('/').pop()}</b>
                              <span className="muted">{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : t("작업본 루트")}</span>
                            </span>
                            {n && (
                              <span className="df-n">
                                <span className="plus">+{n.add}</span> <span className="minus">−{n.del}</span>
                              </span>
                            )}
                            {p?.binary && <span className="df-n muted">bin</span>}
                            <span className={`chg ${f.action}`}>{ACTION_MARK[f.action] ?? '?'}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
              {revision.metadata.length > 0 && (
                <div className="badges">
                  {revision.metadata.map(([key, value]) => (
                    <span key={key} className="badge meta">
                      {key}: {typeof value === 'string' ? value : JSON.stringify(value)}
                    </span>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="muted">{t("리비전을 고르세요")}</p>
          )}
          {tab === 'history' && status && <Compose status={status} busy={busy} onCommit={commitThen} onChanges={() => showTab('changes')} />}
        </aside>
      </main>

      {instance && overview && <InstanceDialog
        path={path.trim()}
        changes={overview.status.files.length}
        drafts={overview.status.local_ahead}
        onMoved={(target) => {
          const from = path.trim();
          setInstance(false);
          const next = settings && { ...settings, recent: [target, ...settings.recent.filter((p) => p !== from && p !== target)].slice(0, RECENT_MAX) };
          if (next) void saveSettings(next);
          addToast(t('작업본을 옮겼습니다: {target}', { target }), 'info');
          setOverview(null);
          void open(target, offline, next);
        }}
        onDeleted={() => {
          const from = path.trim();
          setInstance(false);
          if (settings) void saveSettings({ ...settings, recent: settings.recent.filter((p) => p !== from) });
          addToast(t('작업본을 삭제했습니다: {path}', { path: from }), 'info');
          setOverview(null);
          setPath('');
        }}
        onClose={() => setInstance(false)}
      />}
      {view && (
        <ViewDialog
          path={offline ? undefined : path.trim()}
          initial={view.lines}
          busy={busy}
          result={view.result}
          onApply={(lines) =>
            void run<ViewChange>('apply_view', { lines }, (result) => {
              setView({ lines, result });
              setViewLines(lines);
              // Refresh quietly, so the status bar keeps the view commands.
              invoke<Done<Status>>('working_status', { path: path.trim(), offline: true, quiet: true }).then((d) => setStatus(d.value), () => {});
            })
          }
          onClose={() => setView(null)}
        />
      )}

      {login && <AuthDialog path={path.trim()} remoteUrl={path.trim() ? '' : settings?.server ?? ''}
        onClose={() => setLogin(false)} onChanged={() => { setError(''); if (path.trim()) void open(); }} />}
      {setup && settings && (
        <SetupDialog
          settings={settings}
          firstRun={!settings.setup_done}
          onUpdates={() => { setSetup(false); setUpdateSettings(true); }}
          onDone={(next, target) => {
            setSetup(false);
            setOffline(next.offline);
            void saveSettings(next);
            if (target) void open(target, next.offline, next);
          }}
          onClone={(next, target, url, view, offlineReady, maxSizeGiB) => {
            setSetup(false);
            setOffline(next.offline);
            void saveSettings(next);
            void startJob({ op: 'clone', path: target, url, view, offline_ready: offlineReady, max_size: maxSizeGiB * 1024 ** 3 }, t("받기: {p0}", { p0: url.split('/').pop() }), () => {
              void open(target, next.offline, next);
              // Views saved on the server can only be read once the working copy exists.
              invoke<[string, string[]][]>('server_views', { path: target }).then((views) => {
                if (views.length) addToast(t("이 저장소에는 서버에 저장된 View가 {p0}개 있습니다({p1}). View 버튼에서 고를 수 있어요.", { p0: views.length, p1: views.map(([name]) => name).slice(0, 3).join(', ') }), 'info');
              }, () => {});
            });
          }}
          onCancel={() => {
            setSetup(false);
            // "나중에" on first run still counts as done, so the dialog does not return every start.
            if (!settings.setup_done) void saveSettings({ ...settings, setup_done: true });
          }}
        />
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          title={menu.title}
          entries={toolsFor(toolSet, menu.context)}
          onRun={(entry) => startTool(entry, menu.selection)}
          actions={menu.context === 'file' && menu.selection.files.length === 1 ? fileActions(menu.selection.files[0]) : []}
          onClose={() => setMenu(null)}
        />
      )}

      {pending && (
        <RunDialog
          path={path.trim()}
          entry={pending.entry}
          selection={pending.selection}
          onRun={(answer) => {
            const { entry, selection } = pending;
            setPending(null);
            void runTool(entry, { ...selection, answer });
          }}
          onCancel={() => setPending(null)}
        />
      )}

      {managing && toolSet && (
        <ToolManager
          set={toolSet}
          path={overview ? path.trim() : ''}
          onSavePersonal={savePersonalTools}
          onSaveProject={saveProjectTools}
          onTrust={trustProjectTools}
          onClose={() => setManaging(false)}
        />
      )}

      {newBranch && status && (
        <NewBranchDialog from={status.branch_name} taken={branches.map((b) => b.name)} busy={busy} onCreate={(name, sw) => void createBranch(name, sw)} onClose={() => setNewBranch(false)} />
      )}

      {mergeFrom && status && (
        <MergeDialog path={path.trim()} from={mergeFrom} into={status.branch_name} busy={busy} onMerge={(message) => void mergeBranch(mergeFrom, message)} onClose={() => setMergeFrom(null)} />
      )}

      {historyOf && (
        <FileHistory path={path.trim()} file={historyOf} offline={offline} me={auth?.user?.id ?? settings?.identity ?? ''} onClose={() => setHistoryOf(null)} onCommands={setCommands} />
      )}

      {diff && <DiffDialog {...diff} onClose={() => setDiff(null)} />}
      {blocked && (
        <BlockedDialog
          action={blocked.action}
          files={blocked.files}
          busy={busy}
          onReset={async (paths) => {
            try {
              const done = await invoke<Done<Status>>('reset_local_changes', { path: path.trim(), paths });
              setStatus(done.value);
              setCommands(done.commands);
              const retry = blocked.retry;
              setTimeout(retry, 0);
              return '';
            } catch (e) {
              return String(e);
            }
          }}
          onClose={() => setBlocked(null)}
        />
      )}

      {foldReq && status && (
        <FoldDialog
          request={foldReq}
          busy={busy}
          onFold={(message) => {
            const { base, group, rest } = foldReq;
            setFoldReq(null);
            void restackCall('fold_drafts', { fold: { base, group, message, rest, original_head: status.revision } });
          }}
          onClose={() => setFoldReq(null)}
        />
      )}

      {restackReq && stackInfo && status && (
        <RestackDialog
          path={path.trim()}
          request={restackReq}
          oldBase={stackInfo.fork?.id ?? ''}
          oldOrder={[...stackInfo.drafts].reverse().map((d) => d.id)}
          originalHead={status.revision}
          busy={busy}
          onRun={startRestack}
          onClose={() => setRestackReq(null)}
        />
      )}

      {settings && <Updater settings={settings} saveSettings={saveSettings} runningJob={!!job} settingsOpen={updateSettings} onCloseSettings={() => setUpdateSettings(false)} />}
      {revertOf && (
        <RevertDialog revision={revertOf} busy={busy} onClose={() => setRevertOf(null)}
          onRevert={async (message) => {
            setBusy(true);
            try {
              const done = await invoke<Done<Status>>('revert_revision', { path: path.trim(), revision: revertOf.id, message });
              setCommands(done.commands);
              await refreshHistory(done.value);
              addToast(t("r{p0}을 되돌렸습니다. push하면 서버에도 반영됩니다.", { p0: revertOf.number }), 'push');
              return '';
            } catch (e) {
              return String(e);
            } finally {
              setBusy(false);
            }
          }} />
      )}
      {pickOf && status && (
        <RevertDialog revision={pickOf} busy={busy} pick={status.branch_name} onClose={() => setPickOf(null)}
          onRevert={async (message) => {
            setBusy(true);
            try {
              const done = await invoke<Done<[boolean, Status]>>('pick_revision', { path: path.trim(), revision: pickOf.id, message });
              setCommands(done.commands);
              const [made, next] = done.value;
              await refreshHistory(next);
              addToast(made
                ? t("r{p0}을 {branch}에 가져왔습니다. push하면 서버에도 반영됩니다.", { p0: pickOf.number, branch: next.branch_name })
                : t("{branch}에 이미 같은 변경이 있어 새 리비전을 만들지 않았습니다.", { branch: next.branch_name }), made ? 'push' : 'info');
              return '';
            } catch (e) {
              return String(e);
            } finally {
              setBusy(false);
            }
          }} />
      )}
      {palette && <Palette items={paletteItems()} onClose={() => setPalette(false)} />}
      <Toasts toasts={toasts} onDone={(id) => setToasts((list) => list.filter((t) => t.id !== id))} />

      <ReadsPanel />
      {job && <JobPanel label={job.label} progress={job.progress} cancelling={job.cancelling} onCancel={cancelJob} />}

      {toolRun && <OutputPanel {...toolRun} onClose={() => setToolRun(null)} />}

      <footer className="statusbar" aria-label={t("실행한 Lore 명령")}>
        {commands.map((c) => (
          <code key={c}>{c}</code>
        ))}
      </footer>
      </div>
    </div>
  );
}
