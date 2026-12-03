import { t } from './i18n';
import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import type { AssetPreview, ChangedFile, Resolution, Status } from './types';
import { nestedRootOf } from './nestedLogic';
import { fileExt, fileKind } from './fileKind';

/** How the changed files are laid out: full paths, names only, or tiles with thumbnails. */
export type Layout = 'list' | 'compact' | 'grid';
const LAYOUT_KEY = 'tome.changes.layout';
const LAYOUTS: [Layout, string][] = [['list', '목록'], ['compact', '간략히'], ['grid', '격자']];

export function savedLayout(stored: string | null): Layout {
  return stored === 'compact' || stored === 'grid' ? stored : 'list';
}

/** A file's name and the folder it is in. */
export function splitPath(path: string) {
  const at = path.lastIndexOf('/');
  return at < 0 ? { name: path, folder: '' } : { name: path.slice(at + 1), folder: path.slice(0, at) };
}

const ACTION_LABEL: Record<string, string> = { add: '추가', modify: '수정', delete: '삭제', move: '이동' };

interface Props {
  status: Status;
  busy: boolean;
  onRefresh: () => void;
  onStage: (paths: string[], stage: boolean) => void;
  onCommit: (message: string, push: boolean) => Promise<boolean>;
  onPush: () => void;
  /** Right-click on a file: the custom tools menu. */
  onContext: (e: React.MouseEvent, files: string[]) => void;
  /** Show the file's uncommitted diff. */
  onDiff: (path: string) => void;
  /** While a merge is in progress: what is being merged (branch name if known). */
  mergeLabel: string;
  /** Settle conflicted files, or with null mark them conflicted again. */
  onResolve: (paths: string[], how: Resolution | null) => void;
  onAbortMerge: () => void;
  /** Paths locked on the server (lock board), marked on the files. */
  locked: Set<string>;
  onHistory: (path: string) => void;
  /** 변경 목록의 경로가 놓인 중첩 저장소(다른 Lore 저장소)의 루트들. */
  nested?: string[];
  /** 중첩 저장소를 TOME에서 저장소로 연다. */
  onOpenNested?: (root: string) => void;
  /** Why committing and pushing are off right now (a restack in progress); empty otherwise. */
  blocked?: string;
  /** The working copy's folder, to read thumbnails from. */
  root?: string;
  /** Thumbnails already read (path -> preview), for the grid. */
  previews?: Record<string, AssetPreview>;
  onPreviews?: (list: AssetPreview[]) => void;
}

const RESOLUTION_LABEL: Record<string, string> = { mine: '내 것', theirs: '상대 것', edited: '직접 수정', auto: '자동 병합' };

/** The files of a merge in progress that conflicted, with how each is (to be) settled. */
function Conflicts({ files, label, busy, onResolve, onAbort, onDiff }: { files: ChangedFile[]; label: string; busy: boolean; onResolve: (paths: string[], how: Resolution | null) => void; onAbort: () => void; onDiff: (path: string) => void }) {
  const open = files.filter((f) => f.unresolved);
  return (
    <section className="conflicts">
      <h3>
        {t("병합 중")} <span className="mono">{label}</span>
        <span className={open.length ? 'tag conflict-tag' : 'tag'}>{open.length ? t("충돌 {p0}개 남음", { p0: open.length }) : t("충돌 모두 해결")}</span>
        <button className="link danger" onClick={onAbort} disabled={busy}>
          {t("병합 중단")}
        </button>
      </h3>
      <p className="muted small">{t("텍스트 파일은 충돌 표시(<<<<<<<)를 직접 고친 뒤 “수정 완료”를 누릅니다. 바이너리 에셋은 내 것과 상대 것 중 하나를 고릅니다.")}</p>
      <ul className="file-list">
        {files.map((f) => (
          <li key={f.path} className="conflict-row">
            <span className={f.unresolved ? 'cstate open' : 'cstate'}>{f.unresolved ? t("미해결") : t(RESOLUTION_LABEL[f.resolution] ?? f.resolution)}</span>
            <span className="file-path mono" title={f.path}>
              {f.path}
            </span>
            <span className="conflict-actions">
              {f.unresolved ? (
                <>
                  <button className="ghost small-btn" onClick={() => onResolve([f.path], 'mine')} disabled={busy} title={t("현재 브랜치의 내용을 씁니다")}>
                    {t("내 것")}
                  </button>
                  <button className="ghost small-btn" onClick={() => onResolve([f.path], 'theirs')} disabled={busy} title={t("병합하는 브랜치의 내용을 씁니다")}>
                    {t("상대 것")}
                  </button>
                  <button className="ghost small-btn" onClick={() => onResolve([f.path], 'edited')} disabled={busy} title={t("직접 고친 지금 내용을 씁니다")}>
                    {t("수정 완료")}
                  </button>
                </>
              ) : (
                <button className="ghost small-btn" onClick={() => onResolve([f.path], null)} disabled={busy}>
                  {t("되돌리기")}
                </button>
              )}
              <button className="diff-btn" onClick={() => onDiff(f.path)}>
                diff
              </button>
            </span>
          </li>
        ))}
      </ul>
      {open.length > 1 && (
        <div className="all-buttons">
          <button className="link" onClick={() => onResolve(open.map((f) => f.path), 'mine')} disabled={busy}>
            {t("남은 것 모두 내 것")}
          </button>
          <button className="link" onClick={() => onResolve(open.map((f) => f.path), 'theirs')} disabled={busy}>
            {t("남은 것 모두 상대 것")}
          </button>
        </div>
      )}
    </section>
  );
}

function NestedBadge({ root }: { root: string }) {
  return <span className="badge nested" title={t('다른 Lore 저장소({root}) 안의 경로입니다. 우클릭해 저장소로 열 수 있습니다', { root })}>{t('중첩 저장소')}</span>;
}

interface RowProps { file: ChangedFile; onToggle: () => void; busy: boolean; onContext: (e: React.MouseEvent, files: string[]) => void; onDiff: (path: string) => void; locked: boolean; onHistory: (path: string) => void; nestedRoot?: string; layout: Layout; preview?: AssetPreview }

/** A tile in the grid: thumbnail (or the file's kind), name, and what happened to it. */
function FileTile({ file, onToggle, busy, onContext, onDiff, locked, preview }: RowProps) {
  const { name, folder } = splitPath(file.path);
  return (
    <li className="file-tile">
      <button className="tile-main" onClick={onToggle} onContextMenu={(e) => onContext(e, [file.path])} disabled={busy}
        title={`${file.path}\n${file.staged ? t("스테이징 해제") : t("스테이징")}`}>
        <span className={`tile-thumb ${fileKind(file.path)}`}>
          {preview?.image ? <img src={preview.image} alt="" /> : <span className="tile-ext">{fileExt(file.path)}</span>}
          <span className={`action ${file.action}`}>{t(ACTION_LABEL[file.action] ?? file.action)}</span>
          <span className="move" aria-hidden="true">{file.staged ? '−' : '+'}</span>
        </span>
        <span className="tile-name">{name}</span>
        <span className="tile-folder muted">{folder || '/'}</span>
        {(file.conflict || locked) && (
          <span className="tile-badges">
            {file.conflict && <span className="badge conflict">{t("충돌")}</span>}
            {locked && <span className="badge lock">{t("잠김")}</span>}
          </span>
        )}
      </button>
      {file.action !== 'add' && file.action !== 'delete' && (
        <button className="diff-btn tile-diff" onClick={() => onDiff(file.path)} aria-label={t("{p0} 변경 내용 보기", { p0: file.path })}>diff</button>
      )}
    </li>
  );
}

function FileRow(props: RowProps) {
  const { file, onToggle, busy, onContext, onDiff, locked, onHistory, nestedRoot, layout } = props;
  if (layout === 'grid') return <FileTile {...props} />;
  const { name, folder } = splitPath(file.path);
  return (
    <li className="file-li">
      <button className="file-row" onClick={onToggle} onContextMenu={(e) => onContext(e, [file.path])} disabled={busy} title={file.staged ? t("스테이징 해제") : t("스테이징")}>
        <span className={`action ${file.action}`}>{t(ACTION_LABEL[file.action] ?? file.action)}</span>
        {layout === 'compact' ? (
          <span className="file-path compact" title={file.path}>{name} <span className="muted">{folder}</span></span>
        ) : (
          <span className="file-path mono">{file.path}</span>
        )}
        {file.conflict && <span className="badge conflict">{t("충돌")}</span>}
        {nestedRoot && <NestedBadge root={nestedRoot} />}
        {locked && (
          <span className="badge lock" title={t("서버에 잠긴 파일입니다. 잠근 사람이 풀기 전에는 push할 때 거부될 수 있습니다")}>
            {t("잠김")}
          </span>
        )}
        <span className="move" aria-hidden="true">{file.staged ? '−' : '+'}</span>
      </button>
      {file.action !== 'add' && (
        <button className="diff-btn" onClick={() => onHistory(file.path)} title={t("이 파일을 바꾼 리비전들")} aria-label={t("{p0} 기록", { p0: file.path })}>
          {t("기록")}
        </button>
      )}
      {file.action !== 'add' && file.action !== 'delete' && (
        <button className="diff-btn" onClick={() => onDiff(file.path)} title={t("변경 내용 보기")} aria-label={t("{p0} 변경 내용 보기", { p0: file.path })}>
          diff
        </button>
      )}
    </li>
  );
}

/** The working copy's changes: stage, commit, push. */
export default function Changes({ status, busy, onRefresh, onStage, onCommit, onPush, onContext, onDiff, mergeLabel, onResolve, onAbortMerge, locked, onHistory, nested = [], onOpenNested, blocked = '', previews = {}, onPreviews, root = '' }: Props) {
  const [message, setMessage] = useState('');
  const [layout, setLayout] = useState<Layout>(() => savedLayout(localStorage.getItem(LAYOUT_KEY)));
  function pickLayout(next: Layout) {
    setLayout(next);
    localStorage.setItem(LAYOUT_KEY, next);
  }
  const merging = !!status.merging;
  const conflicts = status.files.filter((f) => !f.directory && f.conflict);
  const unresolved = conflicts.filter((f) => f.unresolved).length;
  // A merge in progress suggests its commit message.
  useEffect(() => {
    if (merging) setMessage((m) => m || `Merge ${mergeLabel}`);
  }, [merging, mergeLabel]);
  const files = status.files.filter((f) => !f.directory && !(merging && f.conflict));
  const staged = files.filter((f) => f.staged);
  const unstaged = files.filter((f) => !f.staged);
  const canCommit = !busy && !blocked && (staged.length > 0 || merging) && unresolved === 0 && message.trim().length > 0;

  // The grid reads thumbnails of the changed files it has not seen yet (a deleted file has none).
  const wanted = layout === 'grid' ? files.filter((f) => f.action !== 'delete' && !(f.path in previews)).map((f) => f.path) : [];
  const wantedKey = wanted.join('\n');
  useEffect(() => {
    if (!wantedKey || !onPreviews || !root) return;
    let gone = false;
    invoke<AssetPreview[]>('asset_previews', { path: root, files: wantedKey.split('\n').slice(0, 200) })
      .then((list) => { if (!gone) onPreviews(list); }, () => {});
    return () => { gone = true; };
  }, [wantedKey, root]);

  async function commit(push: boolean) {
    if (await onCommit(message.trim(), push)) setMessage('');
  }

  return (
    <div className="changes">
      <div className="pane-actions">
        <button className="ghost" onClick={onRefresh} disabled={busy}>{t("다시 검사")}</button>
        <div className="chips layout-chips" role="group" aria-label={t("파일 보기 방식")}>
          {LAYOUTS.map(([value, label]) => (
            <button key={value} className={layout === value ? 'chip active' : 'chip'} aria-pressed={layout === value} onClick={() => pickLayout(value)}>{t(label)}</button>
          ))}
        </div>
        {status.local_ahead && (
          <button className="ghost" onClick={onPush} disabled={busy || merging || !!blocked} title={blocked || (merging ? t("병합을 끝낸 뒤 push합니다") : undefined)}>{t("push")}</button>
        )}
      </div>

      {nested.length > 0 && (
        <section className="nested-repos">
          <h3>{t('중첩 저장소')} <span className="muted">{nested.length}</span></h3>
          <ul className="file-list">
            {nested.map((root) => (
              <li key={root} className="file-li">
                <span className="file-row static" onContextMenu={(e) => onContext(e, [root])}>
                  <span className="file-path mono" title={root}>{root}</span>
                  <NestedBadge root={root} />
                </span>
                {onOpenNested && <button className="diff-btn" onClick={() => onOpenNested(root)}>{t('저장소로 열기')}</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {merging && <Conflicts files={conflicts} label={mergeLabel} busy={busy} onResolve={onResolve} onAbort={onAbortMerge} onDiff={onDiff} />}

      <section>
        <h3>
          {t("스테이징됨")} <span className="muted">{staged.length}</span>
          {staged.length > 0 && (
            <button className="link" onClick={() => onStage(staged.map((f) => f.path), false)} disabled={busy}>{t("모두 해제")}</button>
          )}
        </h3>
        <ul className={`file-list ${layout}`}>
          {staged.map((f) => <FileRow key={f.path} layout={layout} preview={previews[f.path]} file={f} busy={busy} onContext={onContext} onDiff={onDiff} locked={locked.has(f.path)} onHistory={onHistory} nestedRoot={nestedRootOf(f.path, nested)} onToggle={() => onStage([f.path], false)} />)}
        </ul>
      </section>

      <section>
        <h3>
          {t("변경")} <span className="muted">{unstaged.length}</span>
          {unstaged.length > 0 && (
            <button className="link" onClick={() => onStage(unstaged.map((f) => f.path), true)} disabled={busy}>{t("모두 스테이징")}</button>
          )}
        </h3>
        {unstaged.length === 0 && staged.length === 0 ? (
          <p className="muted">{t("변경 없음")}</p>
        ) : (
          <ul className={`file-list ${layout}`}>
            {unstaged.map((f) => <FileRow key={f.path} layout={layout} preview={previews[f.path]} file={f} busy={busy} onContext={onContext} onDiff={onDiff} locked={locked.has(f.path)} onHistory={onHistory} nestedRoot={nestedRootOf(f.path, nested)} onToggle={() => onStage([f.path], true)} />)}
          </ul>
        )}
      </section>

      <form
        className="commit-box"
        onSubmit={(e) => {
          e.preventDefault();
          if (canCommit) void commit(false);
        }}
      >
        <label htmlFor="commit-message">{t("커밋 메시지")}</label>
        <textarea id="commit-message" value={message} onChange={(e) => setMessage(e.target.value)} rows={3} placeholder={merging ? `Merge ${mergeLabel}` : t("무엇을 바꿨나요")} />
        {merging && unresolved > 0 && <p className="muted small">{t("충돌을 모두 정하면 커밋할 수 있습니다.")}</p>}
        {blocked && <p className="muted small">{blocked}</p>}
        <div className="commit-buttons">
          <button type="submit" className="primary" disabled={!canCommit}>{t("커밋")}</button>
          <button type="button" className="primary outline" disabled={!canCommit} onClick={() => void commit(true)}>{t("커밋 후 push")}</button>
        </div>
      </form>
    </div>
  );
}
