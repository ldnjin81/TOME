import { t } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { explainError } from './errors';
import type { Revision } from './types';

/** The files a revert conflicted on, from tome-core's `conflicts:<path>\n<path>…` error. */
export function revertConflicts(error: string): string[] | null {
  return error.startsWith('conflicts:') ? error.slice('conflicts:'.length).split('\n').filter(Boolean) : null;
}

/**
 * Undo a revision with a new revision on the current branch (not pushed), or, with `pick`, bring
 * another branch's revision over as a new revision on the current one.
 */
export function RevertDialog({ revision, busy, onRevert, onClose, pick }: {
  revision: Revision;
  busy: boolean;
  /** The current branch's name: bring the revision over instead of undoing it. */
  pick?: string;
  /** Resolves to '' when done, else the error. */
  onRevert: (message: string) => Promise<string>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = revision.message.split('\n')[0];
  const [message, setMessage] = useState(pick ? revision.message : `Revert "r${revision.number} ${title}"`);
  const [error, setError] = useState('');
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const conflicts = revertConflicts(error);
  return (
    <dialog ref={dialog} className="small-dialog" onClose={onClose} aria-labelledby="rv-title">
      <form method="dialog" onSubmit={async (e) => {
        e.preventDefault();
        const failed = await onRevert(message.trim());
        if (failed) setError(failed);
        else onClose();
      }}>
        <h2 id="rv-title">{pick ? t("r{p0}을 {branch}로 가져오기", { p0: revision.number, branch: pick }) : t("r{p0} 되돌리기", { p0: revision.number })}</h2>
        <p>{pick
          ? t("“{title}”의 변경을 {branch} 위에 새 리비전으로 만듭니다. 원래 브랜치는 그대로이고, push는 따로 합니다.", { title, branch: pick })
          : t("“{title}”의 변경을 없애는 새 리비전을 만듭니다. 원래 리비전은 히스토리에 그대로 남고, push는 따로 합니다.", { title })}</p>
        <label className="field">
          <span>{t("커밋 메시지")}</span>
          {pick
            ? <textarea rows={3} value={message} onChange={(e) => setMessage(e.target.value)} spellCheck={false} />
            : <input value={message} onChange={(e) => setMessage(e.target.value)} spellCheck={false} />}
        </label>
        {conflicts ? (
          <div className="error-line">
            {pick ? t("{branch}에서 같은 곳을 고쳐 가져오면 충돌합니다. 아무것도 바꾸지 않았습니다.", { branch: pick }) : t("그 뒤에 같은 곳을 고친 리비전이 있어 되돌리면 충돌합니다. 아무것도 바꾸지 않았습니다.")}
            <ul className="merge-files">{conflicts.map((f) => <li key={f} className="conflict">{f}</li>)}</ul>
          </div>
        ) : error && <p className="error-line">{explainError(error)}</p>}
        <div className="dialog-buttons">
          <button type="button" className="ghost" onClick={onClose}>{t("취소")}</button>
          <button type="submit" className="primary" disabled={busy || !message.trim()}>{pick ? t("가져오기") : t("되돌리기")}</button>
        </div>
      </form>
    </dialog>
  );
}
