import { t } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { explainError } from './errors';
import type { ChangedFile } from './types';

/** Whether a failed sync or branch switch was refused because of local changes. */
export function blockedByLocalChanges(error: string): boolean {
  return /Local modifications prevent|LocalModifications|local modifications/i.test(error);
}

/**
 * The working files that keep a sync or switch from running: edits, deletions and moves of
 * tracked files are put back by a reset; new files are listed but kept (a reset does not
 * remove them, and they rarely block).
 */
export function blockingFiles(files: ChangedFile[]): { reset: ChangedFile[]; kept: ChangedFile[] } {
  const changed = files.filter((f) => !f.directory && f.action !== 'keep');
  return { reset: changed.filter((f) => f.action !== 'add'), kept: changed.filter((f) => f.action === 'add') };
}

/** Local changes blocked a sync or switch: show the files, and offer to put them back and try again. */
export function BlockedDialog({ action, files, busy, onReset, onClose }: {
  /** What was blocked, such as "동기화" or "main으로 전환". */
  action: string;
  files: ChangedFile[];
  busy: boolean;
  /** Resolves to '' when the files were put back (the action is then run again), else the error. */
  onReset: (paths: string[]) => Promise<string>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const { reset, kept } = blockingFiles(files);
  return (
    <dialog ref={dialog} className="small-dialog" onClose={onClose} aria-labelledby="bl-title">
      <h2 id="bl-title">{t("커밋하지 않은 변경 때문에 {action}을(를) 못 했습니다", { action })}</h2>
      <p>{t("아래 파일을 커밋하거나 되돌린 뒤 다시 하세요. 되돌리면 그 파일의 로컬 수정은 사라집니다.")}</p>
      {reset.length > 0 && <ul className="merge-files blocked-files">{reset.map((f) => <li key={f.path} className="conflict"><span className={`act ${f.action}`}>{f.action}</span> {f.path}</li>)}</ul>}
      {kept.length > 0 && (
        <>
          <p className="muted small">{t("새 파일 {p0}개는 그대로 둡니다.", { p0: kept.length })}</p>
          <ul className="merge-files blocked-files muted">{kept.map((f) => <li key={f.path}>{f.path}</li>)}</ul>
        </>
      )}
      {reset.length === 0 && kept.length === 0 && <p className="muted">{t("바뀐 파일을 찾지 못했습니다. 변경 탭에서 다시 살펴보세요.")}</p>}
      {error && <p className="error-line">{explainError(error)}</p>}
      {reset.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> {t("이 파일들의 로컬 수정을 버려도 됩니다")}
        </label>
      )}
      <div className="dialog-buttons">
        <button type="button" className="ghost" onClick={() => dialog.current?.close()}>{t("취소")}</button>
        <button
          type="button"
          className="primary"
          disabled={busy || !confirm || reset.length === 0}
          onClick={async () => {
            const failed = await onReset(reset.map((f) => f.path));
            if (failed) setError(failed);
            else dialog.current?.close();
          }}
        >
          {t("되돌리고 다시 시도")}
        </button>
      </div>
    </dialog>
  );
}
