import { t, tn } from './i18n';
import { useEffect, useRef, useState } from 'react';
import { explainError } from './errors';
import { invoke } from '@tauri-apps/api/core';
import type { Pick, RestackPlan, RestackPreview } from './types';
import type { RestackRequest } from './Smartlog';
import type { FoldRequest } from './stackLogic';
import { movePick } from './restackLogic';

interface DialogProps {
  path: string;
  request: RestackRequest;
  /** The base the stack sits on now, and its order (oldest first), for the preview. */
  oldBase: string;
  oldOrder: string[];
  originalHead: string;
  busy: boolean;
  onRun: (plan: RestackPlan) => void;
  onClose: () => void;
}

/** What a restack will do before anything changes: the order (editable), and for each revision
 * the files that may conflict and others' locks. Settling a conflicted pick is not offered (Lore's
 * C interface has no cherry-pick resolve), so a binary file both sides changed blocks the run, and
 * a text conflict that automatic merging cannot settle puts everything back. */
export function RestackDialog({ path, request, oldBase, oldOrder, originalHead, busy, onRun, onClose }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [picks, setPicks] = useState<Pick[]>(request.picks);
  const [preview, setPreview] = useState<RestackPreview | null>(null);
  const [error, setError] = useState('');
  const plan: RestackPlan = { onto: request.onto, picks, original_head: originalHead };
  const reordering = request.onto === oldBase;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let stale = false;
    setPreview(null);
    setError('');
    invoke<RestackPreview>('restack_preview', { path, plan, oldBase, oldOrder }).then(
      (p) => !stale && setPreview(p),
      (e) => !stale && setError(String(e)),
    );
    return () => {
      stale = true;
    };
    // The plan changes only with the order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picks]);

  // Shown newest first, like the Smartlog; `picks` is oldest first.
  const shown = [...picks].reverse();
  function move(id: string, by: -1 | 1) {
    const next = movePick(picks, id, by);
    if (next !== picks) setPicks(next);
  }

  const byId = new Map(preview?.picks.map((p) => [p.id, p]) ?? []);
  const binary = preview?.picks.flatMap((p) => p.risks.filter((r) => r.binary)) ?? [];
  const textOnly = preview?.picks.filter((p) => !p.risks.some((r) => r.binary)).length ?? 0;
  const locked = preview?.picks.reduce((n, p) => n + p.locked.length, 0) ?? 0;
  const unchanged = picks.every((p, i) => p.id === oldOrder[i]) && reordering;

  return (
    <dialog ref={dialog} className="restack-dialog" onClose={onClose} aria-labelledby="rs-title">
      <h2 id="rs-title">{reordering ? t("스택 순서 바꾸기 · {p0}개", { p0: picks.length }) : t("커밋 {p0}개를 {p1} 위로 옮깁니다", { p0: picks.length, p1: request.ontoLabel })}</h2>
      <p className="muted small">{t("미리보기입니다. 아직 아무것도 바뀌지 않았습니다. 각 커밋을 새 순서대로 다시 적용하고, push 전까지는 내 작업본에만 있습니다. 새 베이스에 이미 들어 있는 변경은 빈 커밋으로 남기지 않고 뺍니다. 중간에 오류가 나면 시작 전 상태로 되돌립니다.")}</p>

      <ol className="rs-list">
        {shown.map((p, i) => {
          const info = byId.get(p.id);
          return (
            <li key={p.id} className={info?.risks.some((r) => r.binary) ? 'rs-item warn' : 'rs-item'}>
              <span className="rs-order">
                <button className="ghost tiny" onClick={() => move(p.id, -1)} disabled={i === 0} aria-label={t("{p0} 위로 (나중에 적용)", { p0: p.message })}>
                  ▲
                </button>
                <button className="ghost tiny" onClick={() => move(p.id, 1)} disabled={i === shown.length - 1} aria-label={t("{p0} 아래로 (먼저 적용)", { p0: p.message })}>
                  ▼
                </button>
              </span>
              <span className="rs-body">
                <span className="rs-title">
                  <span className="rev-no draft">draft</span> {p.message.split('\n')[0] || t("(메시지 없음)")}
                  <span className="muted small"> {info ? t("· 파일 {p0}개", { p0: info.files.length }) : t("· 파일 {p0}개", { p0: '…' })}</span>
                </span>
                {info?.merge && <span className="rs-note bin">{t("병합 리비전입니다. 옮기면 일반 리비전 하나가 되어 병합 기록(어느 브랜치를 합쳤는지)은 사라집니다.")}</span>}
                {info && !info.merge && info.risks.length === 0 && info.locked.length === 0 && <span className="rs-note ok">{t("겹치는 변경 없음")}</span>}
                {info?.risks.map((r) =>
                  r.binary ? (
                    <span key={r.path} className="rs-note bin">
                      <span className="mono">{r.path}</span> {t("· 바이너리라 자동 병합 불가 — 이 순서로는 restack할 수 없습니다")}
                    </span>
                  ) : (
                    <span key={r.path} className="rs-note text">
                      <span className="mono">{r.path}</span> {t("· 텍스트 — 자동 병합을 시도하고, 충돌하면 restack 전으로 되돌립니다")}
                    </span>
                  ),
                )}
                {info?.locked.map(([file, owner]) => (
                  <span key={file} className="rs-note lock">
                    🔒 <span className="mono">{file}</span> · {t("{p0}님이 잠금", { p0: owner })}
                  </span>
                ))}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="rs-base">
        <span className="rev-no">{reordering ? t("베이스") : t("새 베이스")}</span> {request.ontoLabel}
        {preview && !reordering && <span className="muted small"> {t("· 베이스 사이에 바뀐 파일 {p0}개", { p0: preview.base_changes.length })}</span>}
      </p>

      {error && <p className="error-line">{explainError(error)}</p>}
      <div className="rs-tiles" aria-live="polite">
        <span className="rs-tile ok">
          <strong>{preview ? textOnly : '…'}</strong> {t("자동 적용 예상")}
        </span>
        <span className="rs-tile bin">
          <strong>{preview ? binary.length : '…'}</strong> {t("바이너리 충돌")}
        </span>
        <span className={locked ? 'rs-tile lock' : 'rs-tile'}>
          <strong>{preview ? locked : '…'}</strong> {t("다른 사람 잠금")}
        </span>
      </div>
      <div className="dialog-buttons">
        <button type="button" className="ghost" onClick={() => dialog.current?.close()}>
          {t("취소")}
        </button>
        <button type="button" className="primary" disabled={busy || !preview || unchanged || binary.length > 0} onClick={() => onRun(plan)} title={unchanged ? t("순서가 그대로입니다") : binary.length ? t("양쪽이 바꾼 바이너리 파일이 있어 restack할 수 없습니다") : undefined}>
          {t("Restack 실행")}
        </button>
      </div>
    </dialog>
  );
}

interface FoldProps {
  request: FoldRequest;
  busy: boolean;
  onFold: (message: string) => void;
  onClose: () => void;
}

/** Fold two drafts into one: shows what is folded and lets the message be edited. */
export function FoldDialog({ request, busy, onFold, onClose }: FoldProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState(request.message);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog ref={dialog} className="small-dialog" onClose={onClose} aria-labelledby="fold-title">
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (message.trim()) onFold(message.trim());
        }}
      >
        <h2 id="fold-title">{t("커밋 {p0}개를 하나로 합칩니다", { p0: request.group.length })}</h2>
        <ol className="fold-list">
          {request.messages.map((m, i) => (
            <li key={i}>{m.split('\n')[0] || t("(메시지 없음)")}</li>
          ))}
        </ol>
        <p className="muted small">
          {t("두 커밋의 변경을 합친 커밋 하나가 됩니다. push 전까지는 내 작업본에만 있습니다.")}
          {request.rest.length > 0 && t(" 위에 있는 커밋 {p0}개는 합친 커밋 위에 다시 얹습니다.", { p0: request.rest.length })}
        </p>
        <label className="field">
          <span>{t("합친 커밋 메시지")}</span>
          <textarea className="fold-msg" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} />
        </label>
        <div className="dialog-buttons">
          <button type="button" className="ghost" onClick={() => dialog.current?.close()}>
            {t("취소")}
          </button>
          <button type="submit" className="primary" disabled={busy || !message.trim()}>
            {t("합치기")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
