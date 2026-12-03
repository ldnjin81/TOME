/**
 * The centre pane's head, as in the design mock: the working copy (name, server, connection)
 * with a menu to open another one, and the branch pill with a menu to switch, merge, create and
 * restore branches. They replace the old toolbar and the branch pane.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from './i18n';
import { EdsIcon } from './icons/eds';
import type { Branch, Status } from './types';

/** Closes an open popover on a click outside it or on Escape. */
export function useDismiss(open: boolean, close: () => void) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (ev: MouseEvent) => {
      if (!box.current?.contains(ev.target as Node)) close();
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') close();
    };
    window.addEventListener('mousedown', click);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', click);
      window.removeEventListener('keydown', key);
    };
  }, [open, close]);
  return box;
}

const caret = (
  <svg className="caret" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
);

/** The last folder of a working-copy path, for its title. */
export function folderName(path: string) {
  const parts = path.trim().split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? '';
}

export function RepoMenu({ path, detail, recent, disabled, offline, onOffline, onOpen, onSetup, onInstance }: {
  path: string;
  offline: boolean;
  /** Reads the working copy again, offline or online. */
  onOffline: (offline: boolean) => void;
  /** Server and connection, under the name. */
  detail: ReactNode;
  recent: string[];
  disabled: boolean;
  onOpen: (path: string) => void;
  onSetup: () => void;
  onInstance: (() => void) | null;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const box = useDismiss(open, close);
  const name = folderName(path);
  return (
    <div className="head-menu" ref={box}>
      <button className="repo-head" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} disabled={disabled} title={path || undefined}>
        <span className="repo-name"><span className="repo-title">{name || t("작업본 열기")}</span>{caret}</span>
        <span className="repo-detail">{detail}</span>
      </button>
      {open && (
        <div className="menu head-pop" role="menu">
          {recent.length > 0 && <p className="menu-title">{t("최근 작업본")}</p>}
          {recent.map((p) => (
            <button key={p} role="menuitem" className="menu-item" onClick={() => { close(); onOpen(p); }} title={p}>
              <span className="menu-main">{folderName(p)}</span>
              <span className="menu-tag mono">{p}</span>
            </button>
          ))}
          {recent.length > 0 && <div className="menu-sep" />}
          <button role="menuitemcheckbox" aria-checked={offline} className="menu-item" onClick={() => { close(); onOffline(!offline); }}>
            <span className="menu-main">{t("오프라인으로 읽기")}</span>{offline && <span className="menu-tag">✓</span>}
          </button>
          <div className="menu-sep" />
          <button role="menuitem" className="menu-item" onClick={() => { close(); onSetup(); }}>{t("다른 작업본 열기 · 서버에서 받기…")}</button>
          {onInstance && <button role="menuitem" className="menu-item" onClick={() => { close(); onInstance(); }}>{t("작업본 이동·삭제…")}</button>}
        </div>
      )}
    </div>
  );
}

export function BranchMenu({ status, top, groups, archived, current, busy, offline, restoring, onShow, onSwitch, onMerge, onNew, onRestore }: {
  status: Status;
  top: Branch[];
  groups: [string, Branch[]][];
  archived: Branch[];
  /** The branch shown in the history (may differ from the working copy's). */
  current: string;
  busy: boolean;
  offline: boolean;
  restoring: string;
  onShow: (b: Branch) => void;
  onSwitch: (name: string) => void;
  onMerge: (name: string) => void;
  onNew: () => void;
  onRestore: (b: Branch) => void;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const box = useDismiss(open, close);
  const merging = !!status.merging;
  const row = (b: Branch, label: string) => {
    const mine = b.name === status.branch_name;
    return (
      <li key={b.id} className={b.name === current ? 'branch-row shown' : 'branch-row'}>
        <button className="menu-item" onClick={() => { close(); onShow(b); }} title={t("{name}의 히스토리 보기", { name: b.name })}>
          <span className="menu-main">{label}</span>
          {mine && <span className="badge">{t("현재")}</span>}
        </button>
        {!mine && (
          <span className="branch-row-actions">
            <button className="ghost small-btn" onClick={() => { close(); onSwitch(b.name); }} disabled={busy || merging} title={t("{p0}로 전환", { p0: b.name })}>{t("전환")}</button>
            <button className="ghost small-btn" onClick={() => { close(); onMerge(b.name); }} disabled={busy || merging} title={t("{p0}를 현재 브랜치에 병합", { p0: b.name })}>{t("병합")}</button>
          </span>
        )}
      </li>
    );
  };
  return (
    <div className="head-menu" ref={box}>
      <button className="branch-pill" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} title={t("브랜치")}>
        <EdsIcon name="branch" size={15} />
        {status.branch_name} <span className="muted">· r{status.revision_number}</span>
        {status.local_ahead && <span className="badge ahead">{t("push 대기")}</span>}
        {caret}
      </button>
      {open && (
        <div className="menu head-pop branch-pop" role="menu">
          <ul>{top.map((b) => row(b, b.name))}</ul>
          {groups.map(([group, list]) => (
            <div key={group}>
              <p className="menu-title">{group}/</p>
              <ul>{list.map((b) => row(b, b.name.slice(group.length + 1)))}</ul>
            </div>
          ))}
          {archived.length > 0 && (
            <div>
              <p className="menu-title">{t('보관 브랜치')}</p>
              <ul>
                {archived.map((b) => (
                  <li key={b.id} className="branch-row">
                    <span className="menu-item muted">{b.name}</span>
                    <span className="branch-row-actions" style={{ display: 'flex' }}>
                      <button className="ghost small-btn" onClick={() => onRestore(b)} disabled={busy || offline || merging}>
                        {restoring === b.id ? t('복원 중…') : t('복원')}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="menu-sep" />
          <button role="menuitem" className="menu-item" onClick={() => { close(); onNew(); }} disabled={busy || merging}>{t("+ 새 브랜치")}</button>
        </div>
      )}
    </div>
  );
}
