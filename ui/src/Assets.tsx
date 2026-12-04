import { t, getLocale } from './i18n';
import { Author } from './author';
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ModelStats } from './ModelViewer';

/** three.js comes only with the first 3D model opened. */
const ModelViewer = lazy(() => import('./ModelViewer'));
import { invoke } from '@tauri-apps/api/core';
import type { Asset, AssetListing, AssetPreview, ChangedFile, Lock, TreeEntry } from './types';
import { classTone } from './assetLogic';
import { virtualGrid } from './assetVirtual';

/** 미리보기는 보이는 범위부터 작은 묶음으로 요청한다. */
const BATCH = 24;

const ACTION_LABEL: Record<string, string> = { add: '추가', modify: '수정', delete: '삭제', move: '이동' };

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export interface AssetMarks {
  changed: Map<string, ChangedFile>;
  locks: Map<string, Lock>;
}

/** The status and lock marks for asset cards, by path. */
export function assetMarks(files: ChangedFile[], locks: Lock[]): AssetMarks {
  return { changed: new Map(files.filter((f) => !f.directory).map((f) => [f.path, f])), locks: new Map(locks.map((l) => [l.path, l])) };
}

function Badges({ path, marks, me }: { path: string; marks: AssetMarks; me: string }) {
  const change = marks.changed.get(path);
  const lock = marks.locks.get(path);
  return (
    <>
      {change?.unresolved && <span className="ab conflict">{t("충돌")}</span>}
      {change && !change.unresolved && <span className={`ab change ${change.action}`}>{t(ACTION_LABEL[change.action] ?? change.action)}</span>}
      {lock && (
        <span className={lock.owner === me ? 'ab lock mine' : 'ab lock'} title={t("잠금: {p0}", { p0: lock.owner })}>
          🔒 {lock.owner === me ? t("내 잠금") : <Author name={lock.owner} />}
        </span>
      )}
    </>
  );
}

function Thumb({ asset, preview }: { asset: Asset; preview: AssetPreview | undefined }) {
  if (preview?.image) return <img src={preview.image} alt="" draggable={false} />;
  const cls = preview?.class || (asset.kind === 'umap' ? 'World' : '');
  return (
    <span className={`thumb-ph ${classTone(cls, asset.kind)}`}>
      {preview ? cls || (asset.kind === 'umap' ? 'Map' : t("미리보기 없음")) : ''}
    </span>
  );
}

interface TreeProps {
  path: string;
  folder: string;
  onOpen: (folder: string) => void;
}

/** Folders, opened on demand. */
function FolderTree({ path, folder, onOpen }: TreeProps) {
  const [children, setChildren] = useState<Record<string, { name: string; path: string }[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set(['']));

  async function load(at: string) {
    if (children[at]) return;
    try {
      const listing = await invoke<AssetListing>('list_assets', { path, folder: at });
      setChildren((c) => ({ ...c, [at]: listing.folders }));
    } catch {
      setChildren((c) => ({ ...c, [at]: [] }));
    }
  }

  useEffect(() => {
    setChildren({});
    setOpen(new Set(['']));
  }, [path]);

  // Open the way down to the current folder (and the folder itself, to show what is in it).
  useEffect(() => {
    const parts = folder.split('/').filter(Boolean);
    setOpen((o) => new Set([...o, ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))]));
  }, [folder]);

  useEffect(() => {
    for (const at of open) void load(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, children]);

  function toggle(at: string) {
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(at)) next.delete(at);
      else next.add(at);
      return next;
    });
  }

  function render(at: string, depth: number): React.ReactNode {
    const list = children[at];
    if (!list) return null;
    return list.map((f) => (
      <li key={f.path}>
        <div className={f.path === folder ? 'tree-row active' : 'tree-row'} style={{ paddingLeft: 4 + depth * 14 }}>
          <button className="tree-twisty" onClick={() => toggle(f.path)} aria-label={open.has(f.path) ? t("접기") : t("펼치기")} aria-expanded={open.has(f.path)}>
            {children[f.path]?.length === 0 ? '' : open.has(f.path) ? '▾' : '▸'}
          </button>
          <button className="tree-name" onClick={() => onOpen(f.path)} title={f.path}>
            {f.name}
          </button>
        </div>
        {open.has(f.path) && <ul>{render(f.path, depth + 1)}</ul>}
      </li>
    ));
  }

  return (
    <nav className="folder-tree" aria-label={t("폴더")}>
      <div className={folder === '' ? 'tree-row active' : 'tree-row'}>
        <button className="tree-name root" onClick={() => onOpen('')}>
          {t("작업본 루트")}
        </button>
      </div>
      <ul>{render('', 0)}</ul>
    </nav>
  );
}

interface Props {
  path: string;
  marks: AssetMarks;
  me: string;
  selected: Asset | null;
  previews: Record<string, AssetPreview>;
  onPreviews: (list: AssetPreview[]) => void;
  onSelect: (asset: Asset | null) => void;
  onContext: (e: React.MouseEvent, files: string[]) => void;
  onError: (message: string) => void;
  /** The View changed here ("Add to view"). */
  onViewChange?: () => void;
}

const OUTSIDE_KEY = 'tome.assets.outside';

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** The asset browser: folder tree, and the folder's packages as thumbnails with status and lock marks. */
export default function Assets({ path, marks, me, selected, previews, onPreviews, onSelect, onContext, onError, onViewChange }: Props) {
  const [folder, setFolder] = useState<string | null>(null);
  /** Show what the View leaves out of this folder (Lore's tree, not the disk). */
  const [showOutside, setShowOutside] = useState(() => localStorage.getItem(OUTSIDE_KEY) === '1');
  const [outside, setOutside] = useState<TreeEntry[] | null>(null);
  const [adding, setAdding] = useState('');
  const [listing, setListing] = useState<AssetListing | null>(null);
  const [filter, setFilter] = useState('');
  const [onlyMarked, setOnlyMarked] = useState(false);
  const [size, setSize] = useState(128);
  const asked = useRef(new Map<string, number>());
  const mainRef = useRef<HTMLElement>(null);
  const gridRef = useRef<HTMLUListElement>(null);
  const [geometry, setGeometry] = useState({ width: 600, height: 600, scrollTop: 0, gridTop: 0 });

  // Start in Content when the working copy has one.
  useEffect(() => {
    asked.current.clear();
    setListing(null);
    invoke<AssetListing>('list_assets', { path, folder: '' }).then(
      (root) => setFolder(root.folders.some((f) => f.name === 'Content') ? 'Content' : ''),
      (e) => onError(String(e)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    if (folder === null) return;
    let stale = false;
    setListing(null);
    if (mainRef.current) mainRef.current.scrollTop = 0;
    setGeometry((g) => ({ ...g, scrollTop: 0 }));
    invoke<AssetListing>('list_assets', { path, folder }).then(
      (l) => {
        if (!stale) setListing(l);
      },
      (e) => onError(String(e)),
    );
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, folder]);

  useEffect(() => {
    localStorage.setItem(OUTSIDE_KEY, showOutside ? '1' : '0');
    setOutside(null);
    if (!showOutside || folder === null) return;
    let stale = false;
    invoke<TreeEntry[]>('outside_view', { path, folder }).then((list) => { if (!stale) setOutside(list); }, (e) => onError(String(e)));
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, folder, showOutside]);

  async function addToView(entry: TreeEntry) {
    setAdding(entry.path);
    try {
      await invoke('add_to_view', { path, file: entry.path, folder: entry.folder });
      const [l, o] = await Promise.all([
        invoke<AssetListing>('list_assets', { path, folder: folder ?? '' }),
        invoke<TreeEntry[]>('outside_view', { path, folder: folder ?? '' }),
      ]);
      setListing(l);
      setOutside(o);
      onViewChange?.();
    } catch (e) {
      onError(String(e));
    } finally {
      setAdding('');
    }
  }

  const shown = useMemo(() => {
    if (!listing) return [];
    const needle = filter.trim().toLowerCase();
    return listing.assets.filter((a) => {
      if (onlyMarked && !marks.changed.has(a.path) && !marks.locks.has(a.path)) return false;
      if (!needle) return true;
      return a.name.toLowerCase().includes(needle) || (previews[a.path]?.class ?? '').toLowerCase().includes(needle);
    });
  }, [listing, filter, onlyMarked, marks, previews]);

  useLayoutEffect(() => {
    const main = mainRef.current;
    const grid = gridRef.current;
    if (!main || !grid) return;
    const measure = () => {
      const gridTop = grid.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      setGeometry((current) => current.width === grid.clientWidth && current.height === main.clientHeight && current.scrollTop === main.scrollTop && current.gridTop === gridTop
        ? current : { width: grid.clientWidth, height: main.clientHeight, scrollTop: main.scrollTop, gridTop });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(main);
    observer.observe(grid);
    main.addEventListener('scroll', measure, { passive: true });
    measure();
    return () => {
      main.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, [listing, filter, onlyMarked, size]);

  const range = virtualGrid(shown.length, geometry.width, size, geometry.scrollTop, geometry.height, geometry.gridTop);
  // 클래스 검색은 아직 화면에 없는 에셋의 클래스도 알아야 하므로, 검색할 때만 나머지를 뒤이어 읽는다.
  const previewTargets = filter.trim()
    ? [...shown.slice(range.previewFirst, range.previewEnd), ...(listing?.assets ?? [])]
    : shown.slice(range.previewFirst, range.previewEnd);

  useEffect(() => {
    if (!listing || previewTargets.length === 0) return;
    const seen = asked.current;
    const queued = new Set<string>();
    const want = previewTargets.filter((a) => {
      if (queued.has(a.path)) return false;
      queued.add(a.path);
      if (!seen.has(a.path) && previews[a.path]) seen.set(a.path, a.modified);
      return seen.get(a.path) !== a.modified;
    });
    let stopped = false;
    void (async () => {
      for (let i = 0; i < want.length && !stopped; i += BATCH) {
        const batch = want.slice(i, i + BATCH);
        batch.forEach((a) => seen.set(a.path, a.modified));
        try {
          const result = await invoke<AssetPreview[]>('asset_previews', { path, files: batch.map((a) => a.path) });
          if (stopped) batch.forEach((a) => { if (seen.get(a.path) === a.modified) seen.delete(a.path); });
          else onPreviews(result);
        } catch (e) {
          batch.forEach((a) => { if (seen.get(a.path) === a.modified) seen.delete(a.path); });
          if (!stopped) onError(String(e));
          return;
        }
      }
    })();
    return () => { stopped = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listing, path, range.previewFirst, range.previewEnd, shown]);

  const crumbs = (folder ?? '').split('/').filter(Boolean);

  return (
    <div className="assets">
      <FolderTree path={path} folder={folder ?? ''} onOpen={(f) => { setFolder(f); onSelect(null); }} />
      <section className="asset-main" ref={mainRef}>
        <div className="asset-bar">
          <nav className="crumbs" aria-label={t("현재 폴더")}>
            <button className="link" onClick={() => setFolder('')}>
              {t("루트")}
            </button>
            {crumbs.map((c, i) => (
              <span key={i}>
                {' / '}
                <button className="link" onClick={() => setFolder(crumbs.slice(0, i + 1).join('/'))}>
                  {c}
                </button>
              </span>
            ))}
          </nav>
          <input className="asset-filter" type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("이름·클래스 거르기")} aria-label={t("이름이나 클래스로 거르기")} />
          <label className="check">
            <input type="checkbox" checked={onlyMarked} onChange={(e) => setOnlyMarked(e.target.checked)} />
            {t("변경·잠금만")}
          </label>
          <label className="check" title={t("저장소에는 있지만 View 때문에 이 작업본에 받지 않은 파일과 폴더를 함께 보여 줍니다")}>
            <input type="checkbox" checked={showOutside} onChange={(e) => setShowOutside(e.target.checked)} />
            {t("범위 밖 보기")}
          </label>
          <label className="check size" title={t("썸네일 크기")}>
            <span aria-hidden="true">▫</span>
            <input type="range" min={88} max={224} step={8} value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label={t("썸네일 크기")} />
            <span aria-hidden="true">◻</span>
          </label>
        </div>
        {listing && (
          <p className="asset-count muted small">
            {shown.length !== listing.assets.length
              ? t("에셋 {p0} / {p1}개 · 하위 폴더 {p2}개", { p0: shown.length, p1: listing.assets.length, p2: listing.folders.length })
              : t("에셋 {p0}개 · 하위 폴더 {p1}개", { p0: shown.length, p1: listing.folders.length })}
          </p>
        )}
        {listing && listing.folders.length > 0 && !filter && !onlyMarked && (
          <ul className="subfolders">
            {listing.folders.map((f) => (
              <li key={f.path}>
                <button className="subfolder" onDoubleClick={() => setFolder(f.path)} onClick={() => setFolder(f.path)}>
                  <span aria-hidden="true">📁</span> {f.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        {listing && shown.length === 0 && (listing.assets.length > 0 || listing.folders.length === 0) && <p className="muted asset-empty">{listing.assets.length ? t("거른 결과가 없습니다") : t("이 폴더에는 에셋(.uasset·.umap)이 없습니다")}</p>}
        {showOutside && outside && outside.length > 0 && (
          <section className="outside-view" aria-label={t("View 밖")}>
            <h3 className="muted small">{t("View 밖 — 이 작업본에 받지 않은 것 {p0}개", { p0: outside.length })}</h3>
            <ul>
              {outside.map((entry) => (
                <li key={entry.path} className="outside-row">
                  <span aria-hidden="true">{entry.folder ? '📁' : '·'}</span>
                  <span className="mono">{entry.path.split('/').pop()}</span>
                  {!entry.folder && <span className="muted small">{formatBytes(entry.size)}</span>}
                  <button className="ghost small" onClick={() => void addToView(entry)} disabled={!!adding}
                    title={entry.folder ? t("이 폴더를 View에 넣고 서버에서 받습니다") : t("이 파일을 View에 넣고 서버에서 받습니다")}>
                    {adding === entry.path ? t("받는 중…") : t("View에 추가")}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {showOutside && outside && outside.length === 0 && <p className="muted small outside-none">{t("이 폴더에는 View 밖의 항목이 없습니다")}</p>}
        <ul ref={gridRef} className="asset-grid" style={{ '--thumb': `${size}px`, '--row-height': `${range.rowHeight}px`, paddingTop: range.top, paddingBottom: range.bottom } as React.CSSProperties}>
          {shown.slice(range.first, range.end).map((a) => {
            const preview = previews[a.path];
            return (
              <li key={a.path}>
                <button
                  className={selected?.path === a.path ? 'asset-card active' : 'asset-card'}
                  onClick={() => onSelect(a)}
                  onContextMenu={(e) => {
                    onSelect(a);
                    onContext(e, [a.path]);
                  }}
                  title={`${a.path}${preview?.class ? `\n${preview.class}` : ''}`}
                >
                  <span className="thumb">
                    <Thumb asset={a} preview={preview} />
                    <span className="asset-badges">
                      <Badges path={a.path} marks={marks} me={me} />
                    </span>
                  </span>
                  <span className="asset-name">{a.name}</span>
                  <span className="asset-class muted">{preview?.class || (a.kind === 'umap' ? 'Map' : '')}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

interface DetailsProps {
  /** The working copy. */
  path: string;
  asset: Asset;
  preview: AssetPreview | undefined;
  marks: AssetMarks;
  me: string;
  busy: boolean;
  online: boolean;
  onLock: (lock: boolean) => void;
  onHistory: () => void;
  onChanges: () => void;
}

const AUDIO = new Set(['wav', 'mp3', 'ogg', 'flac', 'm4a']);
const MODELS = new Set(['glb', 'fbx', 'obj']);

/** Turns a source 3D model on a turntable. The file is read only when asked. */
function ModelPreview({ path, file, kind, still }: { path: string; file: string; kind: string; still: React.ReactNode }) {
  const [src, setSrc] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState('');
  const [stats, setStats] = useState<ModelStats | null>(null);
  async function load() {
    setState('loading');
    try {
      setSrc(await invoke<string>('asset_media', { path, file }));
      setState('idle');
    } catch (e) {
      const text = String(e);
      setError(text.startsWith('too_large:') ? t("64MB보다 커서 TOME에서는 열지 않습니다.") : text);
      setState('error');
    }
  }
  if (src) {
    return (
      <div className="model-preview">
        <Suspense fallback={<p className="muted">{t("불러오는 중…")}</p>}>
          <ModelViewer src={src} kind={kind} onStats={setStats} />
        </Suspense>
        {stats && <p className="muted small">{t("메시 {p0}개 · 삼각형 {p1}개", { p0: stats.meshes, p1: stats.triangles.toLocaleString(getLocale()) })}</p>}
      </div>
    );
  }
  return (
    <>
      {still}
      <div className="sound-player">
      <button className="ghost" onClick={() => void load()} disabled={state === 'loading'}>
        {state === 'loading' ? t("불러오는 중…") : t("▶ 3D로 보기")}
      </button>
      {state === 'error' && <p className="error-line">{error}</p>}
      </div>
    </>
  );
}

/** Plays a source sound. The file is read only when asked: a long recording is tens of megabytes. */
function SoundPlayer({ path, file }: { path: string; file: string }) {
  const [src, setSrc] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [error, setError] = useState('');
  async function load() {
    setState('loading');
    try {
      setSrc(await invoke<string>('asset_media', { path, file }));
      setState('idle');
    } catch (e) {
      const text = String(e);
      setError(text.startsWith('too_large:') ? t("64MB보다 커서 TOME에서는 재생하지 않습니다.") : text);
      setState('error');
    }
  }
  if (src) return <audio className="sound-player" src={src} controls autoPlay />;
  return (
    <div className="sound-player">
      <button className="ghost" onClick={() => void load()} disabled={state === 'loading'}>
        {state === 'loading' ? t("불러오는 중…") : t("▶ 들어보기")}
      </button>
      {state === 'error' && <p className="error-line">{error}</p>}
    </div>
  );
}

/** The selected asset: its large thumbnail, facts, and what can be done with it. */
export function AssetDetails({ path, asset, preview, marks, me, busy, online, onLock, onHistory, onChanges }: DetailsProps) {
  const lock = marks.locks.get(asset.path);
  const change = marks.changed.get(asset.path);
  const lockedByOther = !!lock && lock.owner !== me;
  return (
    <div className="asset-details">
      {MODELS.has(asset.kind) ? (
        <ModelPreview key={asset.path} path={path} file={asset.path} kind={asset.kind}
          still={<div className="asset-hero"><Thumb asset={asset} preview={preview} /></div>} />
      ) : (
        <div className="asset-hero">
          <Thumb asset={asset} preview={preview} />
        </div>
      )}
      {AUDIO.has(asset.kind) && <SoundPlayer key={asset.path} path={path} file={asset.path} />}
      <h2 className="asset-title">{asset.name}</h2>
      <p className="asset-path mono">{asset.path}</p>
      <dl>
        <dt>{t("클래스")}</dt>
        <dd>{preview?.class || (asset.kind === 'umap' ? t("World (맵)") : t("알 수 없음"))}</dd>
        <dt>{t("크기")}</dt>
        <dd>{formatSize(asset.size)}</dd>
        <dt>{t("수정")}</dt>
        <dd>{new Date(asset.modified).toLocaleString(getLocale())}</dd>
        {preview?.image && preview.width > 0 && (
          <>
            <dt>{t("썸네일")}</dt>
            <dd>
              {preview.width}×{preview.height}
            </dd>
          </>
        )}
        <dt>{t("상태")}</dt>
        <dd>
          {change ? (change.unresolved ? t("병합 충돌 — 변경 탭에서 정하세요") : t("{p0}됨{p1}", { p0: t(ACTION_LABEL[change.action] ?? change.action), p1: change.staged ? t(' · 스테이지됨') : '' })) : t("변경 없음")}
        </dd>
        <dt>{t("잠금@@상세")}</dt>
        <dd>{lock ? (lock.owner === me ? t("내가 잠금") : t("{p0}님이 잠금", { p0: lock.owner })) : t("잠기지 않음")}</dd>
      </dl>
      <div className="asset-actions">
        {lock && lock.owner === me ? (
          <button className="primary" onClick={() => onLock(false)} disabled={busy || !online}>
            {t("잠금 풀기")}
          </button>
        ) : (
          <button className="primary" onClick={() => onLock(true)} disabled={busy || !online || lockedByOther} title={lockedByOther ? t("{p0}님이 잠그고 있습니다", { p0: lock!.owner }) : t("다른 사람이 동시에 고치지 못하게 잠급니다")}>
            {t("잠그기")}
          </button>
        )}
        <button className="ghost" onClick={onHistory}>
          {t("파일 기록")}
        </button>
        {change && (
          <button className="ghost" onClick={onChanges}>
            {t("변경 탭에서 보기")}
          </button>
        )}
      </div>
      {!online && <p className="muted small">{t("오프라인이라 잠금을 바꿀 수 없습니다.")}</p>}
      {lockedByOther && <p className="warn-line">{t("{p0}님이 작업 중입니다. 고치기 전에 풀릴 때까지 기다리거나 연락하세요.", { p0: lock!.owner })}</p>}
    </div>
  );
}
