import { t, getLocale } from './i18n';
import { RevisionGlyph } from './Glyph';
import { useState } from 'react';
import type { Branch, Graph, GraphRow, Pick, Revision, Segment, StackInfo, Status } from './types';
import { foldWithBelow, reorderPicks, type FoldRequest } from './stackLogic';
import { Author, authorHue } from './author';
import { explainError } from './errors';

/** How a lane segment is drawn: public history, folded history, my stack, uncommitted work. */
type Line = 'public' | 'dotted' | 'stack' | 'wip' | null;
type Node = 'public' | 'draft' | 'head' | 'wip' | null;
interface Cell {
  top?: Line;
  node?: Node;
  bottom?: Line;
}

/** A revision on a lane: the Lore mark (EDS), as in the full graph. A draft (not pushed) is faint
 * in a dashed ring; the working copy's revision is drawn larger. */
function NodeGlyph({ node }: { node: 'public' | 'draft' | 'head' }) {
  const r = node === 'head' ? 8 : 7;
  const size = 2 * r + 4;
  return (
    <svg className={`node-glyph ${node}`} width={size} height={size} viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}>
      <RevisionGlyph r={r} color={node === 'public' ? 'var(--muted)' : 'var(--accent)'} draft={node === 'draft'} backdrop="transparent" />
    </svg>
  );
}

/** Two lane columns: 0 = the branch's public history, 1 = my stack on top of it. `join` curves
 * lane 1 into this row's node: from above (`stack`, the base of my stack) or from below (`merge`,
 * the second parent of a merge). */
function Lanes({ cells, join }: { cells: [Cell, Cell]; join?: 'stack' | 'merge' }) {
  return (
    <span className="lanes" aria-hidden="true">
      {join && <span className={`join ${join}`} />}
      {cells.map((cell, i) =>
        cell.node ? (
          <span key={i} className="lane">
            <span className={`seg top ${cell.top ?? 'none'}`} />
            {cell.node === 'wip' ? <span className="dot wip" /> : <NodeGlyph node={cell.node} />}
            <span className={`seg ${cell.bottom ?? 'none'}`} />
          </span>
        ) : (
          <span key={i} className="lane">
            <span className={`seg ${cell.top ?? cell.bottom ?? 'none'}`} />
          </span>
        ),
      )}
    </span>
  );
}

function relativeTime(ms: number) {
  if (!ms) return '';
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return t("방금");
  if (minutes < 60) return t("{p0}분 전", { p0: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("{p0}시간 전", { p0: hours });
  const days = Math.round(hours / 24);
  if (days < 30) return t("{p0}일 전", { p0: days });
  return new Date(ms).toLocaleDateString(getLocale());
}

/** A revision is a draft when it is on this branch locally but not yet pushed. With the stack
 * read from the server that is exact; without it, revision numbers above the server's tell it
 * (numbers collide once the branch has diverged). */
export function isDraft(revision: Revision, status: Status | undefined, stack?: StackInfo | null) {
  if (stack?.remote_head) return stack.drafts.some((d) => d.id === revision.id);
  return !!status && status.local_ahead && revision.branch_id === status.branch_id && revision.number > status.remote_number;
}

/** A restack the user asked for by dragging: the picks (oldest first) onto a base. */
export interface RestackRequest {
  onto: string;
  ontoLabel: string;
  picks: Pick[];
}

interface Props {
  status: Status;
  history: Revision[];
  /** Every branch laid out in lanes; null until loaded. */
  graph: Graph | null;
  branches: Branch[];
  /** My stack against the server; null until read (or offline). */
  stack: StackInfo | null;
  selected: string | null;
  mode: 'stack' | 'all' | 'team';
  busy: boolean;
  onMode: (mode: 'stack' | 'all' | 'team') => void;
  onSelect: (id: string) => void;
  onCommit: () => void;
  onSync: () => void;
  /** Right-click on a revision: the custom tools menu. */
  onContext: (e: React.MouseEvent, revision: Revision) => void;
  /** My identity: my revisions show 나. */
  me: string;
  /** Opens the restack preview (drag and drop, or the button). */
  onRestack: (request: RestackRequest) => void;
  /** A restack is stopped on a conflict: no new commits or restacks until it is settled. */
  /** Fold a draft with the one below it (opens the fold dialog). */
  onFold: (request: FoldRequest) => void;
}


export default function Smartlog({ status, history, stack, graph, branches, selected, mode, busy, onMode, onSelect, onCommit, onSync, onContext, me, onRestack, onFold }: Props) {
  // The stack is always the working copy's branch; the graph shows every branch.
  const shown = mode;
  const draftCount = stack?.remote_head ? stack.drafts.length : history.filter((r) => isDraft(r, status)).length;

  return (
    <div className="smartlog-body">
      <div className="smartlog-head">
        <div className="chips" role="group" aria-label={t("보기")}>
          <button className={shown === 'stack' ? 'chip active' : 'chip'} onClick={() => onMode('stack')}>
            {t("내 스택")}
            {draftCount > 0 && <span className="chip-n">{draftCount}</span>}
          </button>
          <button className={shown === 'all' ? 'chip active' : 'chip'} onClick={() => onMode('all')}>
            {t("전체 그래프")}
          </button>
          <button className={shown === 'team' ? 'chip active' : 'chip'} onClick={() => onMode('team')} title={t("브랜치마다 가장 최근 리비전")}>
            {t("팀 head")}
          </button>
        </div>
        {shown === 'all' && <span className="muted">{t("모든 브랜치")}</span>}
      </div>
      {shown === 'stack' ? (
        <Stack me={me} status={status} history={history} stack={stack} selected={selected} busy={busy} onSelect={onSelect} onCommit={onCommit} onSync={onSync} onAll={() => onMode('all')} onContext={onContext} onRestack={onRestack} onFold={onFold} />
      ) : shown === 'team' ? (
        <TeamView me={me} status={status} graph={graph} branches={branches} selected={selected} onSelect={onSelect} onContext={onContext} />
      ) : (
        <GraphView me={me} status={status} stack={stack} graph={graph} branches={branches} selected={selected} onSelect={onSelect} onContext={onContext} />
      )}
    </div>
  );
}

function RevisionText({ revision, draft, tags }: { revision: Revision; draft: boolean; tags?: React.ReactNode; me?: string }) {
  return (
    <span className="rev-text slim">
      <span className={draft ? 'rev-message strong' : 'rev-message'}>{revision.message.split('\n')[0] || t("(메시지 없음)")}</span>
      {draft && <span className="tag draft-tag">{t("미푸시")}</span>}
      {tags}
      <span className={draft ? 'rev-no draft' : 'rev-no'}>r{revision.number}</span>
    </span>
  );
}

/** Today, yesterday or the date: the separator above a day's revisions. */
function dayLabel(ms: number) {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(new Date()) - day(new Date(ms))) / 86400000);
  if (diff === 0) return t("오늘");
  if (diff === 1) return t("어제");
  return new Date(ms).toLocaleDateString(getLocale(), { month: 'long', day: 'numeric', weekday: 'short' });
}

/** The time of day for a revision of today, else its relative age. */
function clock(ms: number) {
  if (!ms) return '';
  const today = new Date().toDateString() === new Date(ms).toDateString();
  return today ? new Date(ms).toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' }) : relativeTime(ms);
}

/** An author's initials on their colour, as in the design mock. */
export function Avatar({ name }: { name: string }) {
  const letters = name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  return <span className="avatar" style={{ '--author-hue': authorHue(name) } as React.CSSProperties} aria-hidden="true">{letters}</span>;
}

/** The head of a run of revisions by one author: their avatar, name and time, with the lanes
 * passing through. */
function WhoRow({ lanes, name, me, time }: { lanes: [Cell, Cell]; name: string; me: string; time: number }) {
  return (
    <li className="who-row" aria-hidden="true">
      <Lanes cells={lanes} />
      <span className="who">
        <Avatar name={name} />
        <Author name={name} me={me} />
        <time>{clock(time)}</time>
      </span>
    </li>
  );
}

/** A day separator with the lanes passing through. */
function DayRow({ lanes, time }: { lanes: [Cell, Cell]; time: number }) {
  return (
    <li className="day-row">
      <Lanes cells={lanes} />
      <span className="when">{dayLabel(time)}</span>
    </li>
  );
}

/** Where a dragged draft would land: before (newer than) or after (older than) a draft. */
type DropAt = { id: string; side: 'before' | 'after' } | 'server' | null;

const toPick = (r: Revision): Pick => ({ id: r.id, message: r.message });

/** My work against the remote: server head, uncommitted changes, drafts, and the base they sit on.
 * Drafts can be dragged: onto the server's head to move the whole stack there (restack), or
 * between each other to reorder. */
function Stack({
  me,
  status,
  history,
  stack,
  selected,
  busy,
  onSelect,
  onCommit,
  onSync,
  onAll,
  onContext,
  onRestack,
  onFold,
}: {
  me: string;
  status: Status;
  history: Revision[];
  stack: StackInfo | null;
  selected: string | null;
  busy: boolean;
  onSelect: (id: string) => void;
  onCommit: () => void;
  onSync: () => void;
  onAll: () => void;
  onContext: (e: React.MouseEvent, revision: Revision) => void;
  onRestack: (request: RestackRequest) => void;
  onFold: (request: FoldRequest) => void;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<DropAt>(null);
  const exact = !!stack?.remote_head;
  const drafts = exact ? stack!.drafts : history.filter((r) => isDraft(r, status));
  const base = (exact ? stack!.fork : null) ?? history.find((r) => !isDraft(r, status, stack));
  const changed = status.files.filter((f) => !f.directory);
  const wip = changed.length > 0;
  const incoming = exact ? stack!.incoming : [];
  // Lore keeps saying the server is ahead after a restack until the push; the stack knows better.
  const remote = exact ? incoming.length > 0 : status.remote_ahead;
  const newOnServer = exact ? incoming.length : base ? Math.max(status.remote_number - base.number, 0) : 0;
  const diverged = remote && drafts.length > 0;
  const stackShown = wip || drafts.length > 0;
  const older = base ? Math.max(base.number - 1, 0) : 0;
  // Restack needs the stack as the server sees it, and no uncommitted changes.
  const canDrag = exact && !busy && !wip && drafts.length > 0;
  const dragTitle = !exact ? t("서버에 연결되어야 순서를 바꿀 수 있습니다") : wip ? t("미커밋 변경을 먼저 커밋하거나 되돌리세요") : t("끌어서 순서 바꾸기 · 서버 리비전 위로 끌면 restack");
  const head = incoming[0];

  function restackOntoServer() {
    if (!stack || !head) return;
    onRestack({ onto: stack.remote_head, ontoLabel: `r${head.number} ${head.message.split('\n')[0]}`, picks: [...drafts].reverse().map(toPick) });
  }

  function reorder(dragged: string, target: string, side: 'before' | 'after') {
    if (!base) return;
    const picks = reorderPicks(drafts, dragged, target, side);
    if (!picks) return;
    onRestack({ onto: base.id, ontoLabel: `r${base.number} ${base.message.split('\n')[0]}`, picks });
  }

  function endDrag() {
    setDragging(null);
    setDropAt(null);
  }

  return (
    <ol className={dragging ? 'log stack dragging' : 'log stack'}>
      {remote && (
        <li
          className={dropAt === 'server' ? 'lrow drop-target' : 'lrow'}
          onDragOver={(e) => {
            if (!dragging || !diverged) return;
            e.preventDefault();
            setDropAt('server');
          }}
          onDragLeave={() => setDropAt((d) => (d === 'server' ? null : d))}
          onDrop={(e) => {
            e.preventDefault();
            endDrag();
            restackOntoServer();
          }}
        >
          <Lanes cells={[{ node: 'public', bottom: 'dotted' }, {}]} />
          <span className="rev-text">
            <span className="rev-title">
              <span className="rev-no">r{head?.number ?? status.remote_number}</span>
              <span className="rev-message">{head ? head.message.split('\n')[0] || t("(메시지 없음)") : t("서버의 {p0}", { p0: status.branch_name })}</span>
              <span className="tag behind">{newOnServer ? t("↓ {p0} 리비전", { p0: newOnServer }) : t("↓ 새 리비전")}</span>
            </span>
            {diverged ? (
              <span className="rev-meta diverged">
                {t("서버에 새 리비전이 있어 지금은 push할 수 없습니다 ·")}{' '}
                <button className="link" onClick={restackOntoServer} disabled={busy || !canDrag} title={canDrag ? t("내 스택을 서버 리비전 위로 옮겨 일직선으로 만듭니다") : dragTitle}>
                  {t("내 스택을 위로 옮기기 (restack)")}
                </button>{' '}
                ·{' '}
                <button className="link" onClick={onSync} disabled={busy} title={t("서버 리비전을 받아 병합 리비전을 하나 만듭니다")}>
                  {t("병합해서 받기 (sync)")}
                </button>
              </span>
            ) : (
              <span className="rev-meta">
                {t("아직 받지 않은 리비전이 있습니다 ·")}{' '}
                <button className="link" onClick={onSync} disabled={busy}>
                  Sync
                </button>
              </span>
            )}
          </span>
        </li>
      )}

      {wip && (
        <li className="lrow">
          <Lanes cells={[{ top: remote ? 'dotted' : null }, { node: 'wip', bottom: 'wip' }]} />
          <span className="wip-card">
            <span className="wip-text">
              <strong>{t("작업 중인 변경 {p0}개", { p0: changed.length })}</strong>
              <small className="muted">
                {changed.slice(0, 2).map((f) => f.path.split('/').pop()).join(', ')}
                {changed.length > 2 && t(" 외 {p0}개", { p0: changed.length - 2 })}
                {' · '}{t("스테이징 {p0}", { p0: changed.filter((f) => f.staged).length })}
              </small>
            </span>
            <button className="ghost" onClick={onCommit}>
              {t("변경 보기")}
            </button>
          </span>
        </li>
      )}

      {drafts.map((r, i) => {
        const marker = dropAt && dropAt !== 'server' && dropAt.id === r.id ? ` drop-${dropAt.side}` : '';
        const prev = drafts[i - 1];
        const newDay = !prev || dayLabel(prev.timestamp) !== dayLabel(r.timestamp);
        const through: [Cell, Cell] = [{ top: remote ? 'dotted' : null }, { top: i === 0 && !wip ? null : i === 0 ? 'wip' : 'stack' }];
        return [
          newDay && <DayRow key={`${r.id}-day`} lanes={through} time={r.timestamp} />,
          (newDay || prev.author !== r.author) && <WhoRow key={`${r.id}-who`} lanes={through} name={r.author} me={me} time={r.timestamp} />,
          <li
            key={r.id}
            className={`draft-li${marker}`}
            onDragOver={(e) => {
              if (!dragging || dragging === r.id) return;
              e.preventDefault();
              const box = e.currentTarget.getBoundingClientRect();
              setDropAt({ id: r.id, side: e.clientY < box.top + box.height / 2 ? 'before' : 'after' });
            }}
            onDrop={(e) => {
              e.preventDefault();
              const at = dropAt;
              const dragged = dragging;
              endDrag();
              if (dragged && at && at !== 'server') reorder(dragged, at.id, at.side);
            }}
          >
            <button
              className={`${r.id === selected ? 'lrow draft active' : 'lrow draft'}${dragging === r.id ? ' lifted' : ''}`}
              draggable={canDrag}
              title={drafts.length > 1 || diverged ? dragTitle : undefined}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', r.id);
                setDragging(r.id);
              }}
              onDragEnd={endDrag}
              onClick={() => onSelect(r.id)}
              onContextMenu={(e) => onContext(e, r)}
            >
              <Lanes cells={[{ top: remote ? 'dotted' : null }, { top: i === 0 && !wip ? null : 'stack', node: i === 0 ? 'head' : 'draft', bottom: 'stack' }]} />
              <RevisionText me={me} revision={r} draft tags={i === 0 && <span className="tag">{t("작업 중")}</span>} />
              {canDrag && (drafts.length > 1 || diverged) && (
                <span className="grip" aria-hidden="true">
                  ⠿
                </span>
              )}
            </button>
            {canDrag && i + 1 < drafts.length && (
              <span className="draft-actions">
                <button
                  className="ghost small-btn"
                  onClick={() => {
                    const request = foldWithBelow(drafts, r.id);
                    if (request) onFold(request);
                  }}
                  title={t("이 커밋과 바로 아래 커밋을 하나로 합칩니다")}
                >
                  {t("아래와 합치기")}
                </button>
              </span>
            )}
          </li>,
        ];
      })}

      {base && (() => {
        const last = drafts[drafts.length - 1];
        const through: [Cell, Cell] = [{ top: remote ? 'dotted' : null }, { top: drafts.length ? 'stack' : wip ? 'wip' : null }];
        const newDay = !last || dayLabel(last.timestamp) !== dayLabel(base.timestamp);
        return [
          newDay && <DayRow key="base-day" lanes={through} time={base.timestamp} />,
          (newDay || last.author !== base.author) && <WhoRow key="base-who" lanes={through} name={base.author} me={me} time={base.timestamp} />,
        ];
      })()}
      {base && (
        <li>
          <button className={base.id === selected ? 'lrow active' : 'lrow'} onClick={() => onSelect(base.id)} onContextMenu={(e) => onContext(e, base)}>
            <Lanes cells={[{ top: remote ? 'dotted' : null, node: 'public', bottom: older ? 'dotted' : null }, {}]} join={stackShown ? 'stack' : undefined} />
            <RevisionText
              me={me}
              revision={base}
              draft={false}
              tags={<span className="tag">{stackShown ? t("내 스택의 베이스") : base.id === status.revision ? t("작업본") : t("최신")}</span>}
            />
          </button>
        </li>
      )}

      {!base && !stackShown && <li className="muted empty">{t("리비전이 없습니다")}</li>}

      {older > 0 && (
        <li className="fold">
          {t("⋮ 이전 public 리비전 {p0}개 ·", { p0: older.toLocaleString(getLocale()) })}{' '}
          <button className="link" onClick={onAll}>
            {t("전체 그래프 보기")}
          </button>
        </li>
      )}
    </ol>
  );
}

const LANE = 18;
const ROW = 48;
const MID = 24;

const laneX = (lane: number) => lane * LANE + LANE / 2;
const endY = (end: Segment['from'] | Segment['to']) => (end === 'top' ? 0 : end === 'mid' ? MID : ROW);

/** Lane color from the branch id, so a renamed branch keeps its color; the current branch uses the accent. */
export function branchColor(branchId: string, current: string) {
  if (!branchId) return 'var(--public-line)';
  if (branchId === current) return 'var(--accent)';
  let hash = 0;
  for (const ch of branchId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 55% 52%)`;
}

function segmentPath(s: Segment) {
  const [x1, y1, x2, y2] = [laneX(s.from_lane), endY(s.from), laneX(s.to_lane), endY(s.to)];
  if (x1 === x2) return `M${x1} ${y1}V${y2}`;
  const my = (y1 + y2) / 2;
  return `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
}

/** One row's lanes: lines through the row, the node, and stubs for parents that were not loaded. */
function RowGraph({ row, width, color, draft }: { row: GraphRow; width: number; color: (id: string) => string; draft: boolean }) {
  const x = laneX(row.lane);
  const own = color(row.revision.id);
  return (
    <svg className="row-graph" width={width * LANE} height={ROW} viewBox={`0 0 ${width * LANE} ${ROW}`} aria-hidden="true">
      {row.segments.map((s, i) => (
        <path key={i} d={segmentPath(s)} fill="none" stroke={color(s.target)} strokeWidth="2" />
      ))}
      {row.missing.map((p, i) =>
        p === row.revision.parents[0] ? (
          <path key={p} d={`M${x} ${MID}V${ROW}`} fill="none" stroke={own} strokeWidth="2" strokeDasharray="2 3">
            <title>{t("더 이전 리비전은 불러오지 않았습니다")}</title>
          </path>
        ) : (
          <g key={p}>
            <title>{t("병합된 쪽 리비전을 불러오지 못했습니다")}</title>
            <path d={`M${x} ${MID}Q${x + LANE * 0.8} ${MID} ${x + LANE * 0.8} ${ROW - 8 - i * 2}`} fill="none" stroke="var(--public-line)" strokeWidth="2" strokeDasharray="2 3" />
            <circle cx={x + LANE * 0.8} cy={ROW - 6 - i * 2} r="2.5" fill="var(--surface)" stroke="var(--public-line)" strokeWidth="1.5" />
          </g>
        ),
      )}
      <RevisionGlyph x={x} y={MID} r={7} color={own} draft={draft} merge={row.revision.parents.length > 1} />
    </svg>
  );
}

/** Every branch, laid out in lanes by tome-core (graph.rs). */
function GraphView({ me, status, stack, graph, branches, selected, onSelect, onContext }: { status: Status; stack: StackInfo | null; graph: Graph | null; branches: Branch[]; selected: string | null; onSelect: (id: string) => void; onContext: (e: React.MouseEvent, revision: Revision) => void; me: string }) {
  if (!graph) return <p className="muted empty">{t("그래프를 불러오는 중…")}</p>;
  // A revision without a branch id (some merges) takes its child's, so a lane keeps one color.
  const branchOf = new Map<string, string>();
  for (const { revision: r } of graph.rows) {
    if (r.branch_id) branchOf.set(r.id, r.branch_id);
    const own = branchOf.get(r.id) ?? '';
    const first = r.parents[0];
    if (first && own && !branchOf.has(first)) branchOf.set(first, own);
  }
  const color = (id: string) => branchColor(branchOf.get(id) ?? '', status.branch_id);
  const heads = new Map<string, string[]>();
  for (const b of branches) heads.set(b.latest, [...(heads.get(b.latest) ?? []), b.name]);
  const width = Math.max(1, ...graph.rows.map((r) => r.width));
  return (
    <>
      {graph.remote_error && <p className="muted note-line" role="status">{t("서버 브랜치를 읽지 못해 이 작업본에 있는 브랜치만 보여 줍니다.")} {explainError(graph.remote_error)}</p>}
      {graph.incomplete.length > 0 && <p className="muted note-line">{t("일부 브랜치는 끝까지 읽지 못했습니다:")} {graph.incomplete.join(' · ')}</p>}
      <ol className="log graph">
        {graph.rows.map((row) => {
          const r = row.revision;
          const draft = isDraft(r, status, stack);
          const tint = branchColor(branchOf.get(r.id) ?? '', status.branch_id);
          return (
            <li key={r.id}>
              <button className={r.id === selected ? 'grow active' : 'grow'} onClick={() => onSelect(r.id)} onContextMenu={(e) => onContext(e, r)}>
                <RowGraph row={row} width={width} color={color} draft={draft} />
                <span className="rev-title">
                  <span className={draft ? 'rev-no draft' : 'rev-no'}>r{r.number}</span>
                  {(heads.get(r.id) ?? []).map((name) => (
                    <span key={name} className="tag head" style={{ borderColor: tint, color: tint }}>
                      {name}
                    </span>
                  ))}
                  <span className="rev-message">{r.message || t("(메시지 없음)")}</span>
                  <span className="rev-meta inline">
                    <Author name={r.author} me={me} /> · {relativeTime(r.timestamp)}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

/** Each branch's latest revision, newest first: who is working on what. */
function TeamView({ me, status, graph, branches, selected, onSelect, onContext }: { me: string; status: Status; graph: Graph | null; branches: Branch[]; selected: string | null; onSelect: (id: string) => void; onContext: (e: React.MouseEvent, revision: Revision) => void }) {
  if (!graph) return <p className="muted empty">{t("불러오는 중…")}</p>;
  const byId = new Map(graph.rows.map((row) => [row.revision.id, row.revision]));
  const heads = branches
    .map((b) => ({ branch: b, revision: byId.get(b.latest) }))
    .filter((h): h is { branch: Branch; revision: Revision } => !!h.revision)
    .sort((a, b) => b.revision.timestamp - a.revision.timestamp);
  if (heads.length === 0) return <p className="muted empty">{t("리비전이 없습니다")}</p>;
  return (
    <ol className="log team">
      {heads.map(({ branch, revision }, i) => {
        const newDay = i === 0 || dayLabel(heads[i - 1].revision.timestamp) !== dayLabel(revision.timestamp);
        return [
          newDay && <li key={`${branch.id}-day`} className="day-row"><span className="when">{dayLabel(revision.timestamp)}</span></li>,
          <li key={branch.id}>
            <button className={revision.id === selected ? 'team-row active' : 'team-row'} onClick={() => onSelect(revision.id)} onContextMenu={(e) => onContext(e, revision)}>
              <Avatar name={revision.author} />
              <span className="team-who"><Author name={revision.author} me={me} /><time>{clock(revision.timestamp)}</time></span>
              <span className="rev-message">{revision.message.split('\n')[0] || t("(메시지 없음)")}</span>
              <span className={branch.name === status.branch_name ? 'team-branch mine' : 'team-branch'}>{branch.name}</span>
              <span className="rev-no">r{revision.number}</span>
            </button>
          </li>,
        ];
      })}
    </ol>
  );
}
