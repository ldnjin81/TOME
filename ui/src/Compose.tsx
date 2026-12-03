/**
 * The commit box at the foot of the details pane, as in the design mock: a message, Ctrl+Enter
 * to commit, and a split button whose main half commits and pushes. It commits what is staged;
 * staging stays on the changes screen.
 */
import { useState } from 'react';
import { t } from './i18n';
import { useDismiss } from './HeadMenus';
import type { Status } from './types';

export default function Compose({ status, busy, onCommit, onChanges }: {
  status: Status;
  busy: boolean;
  /** Resolves true when the commit went through. */
  onCommit: (message: string, push: boolean) => Promise<boolean>;
  onChanges: () => void;
}) {
  const [message, setMessage] = useState('');
  const [menu, setMenu] = useState(false);
  const box = useDismiss(menu, () => setMenu(false));
  const staged = status.files.filter((f) => f.staged && !f.directory).length;
  const changed = status.files.filter((f) => !f.directory).length;
  const ready = staged > 0 && !!message.trim() && !busy;

  async function commit(push: boolean) {
    setMenu(false);
    if (!ready) return;
    if (await onCommit(message.trim(), push)) setMessage('');
  }

  return (
    <section className="compose" aria-label={t("커밋")}>
      <textarea value={message} onChange={(e) => setMessage(e.target.value)} placeholder={t("무엇을 바꿨나요?")} rows={2}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void commit(false);
          }
        }} />
      <div className="compose-row">
        {staged > 0 ? (
          <small className="muted">{t("스테이징 {p0}개 · Ctrl+Enter로 커밋", { p0: staged })}</small>
        ) : (
          <small className="muted">
            {changed > 0 ? t("스테이징한 변경이 없어요 ·") : t("바뀐 파일이 없어요")}{' '}
            {changed > 0 && <button className="link" onClick={onChanges}>{t("변경 보기")}</button>}
          </small>
        )}
        <div className="split" ref={box}>
          <button className="split-main" onClick={() => void commit(true)} disabled={!ready}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V7M6 12l6-6 6 6" /></svg>
            {t("커밋하고 푸시")}
          </button>
          <button className="split-more" onClick={() => setMenu(!menu)} disabled={!ready} aria-label={t("다른 방법")} aria-haspopup="menu" aria-expanded={menu}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
          {menu && (
            <div className="menu split-menu" role="menu">
              <button role="menuitem" className="menu-item" onClick={() => void commit(false)}>{t("커밋만 (push는 나중에)")}</button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
