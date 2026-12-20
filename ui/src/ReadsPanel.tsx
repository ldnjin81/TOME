import { t } from './i18n';
import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

/** A long read the backend runs with a Lore cancel token (`lore-read` events). */
export interface Read {
  id: number;
  kind: string;
  detail: string;
  started: number;
}

/** Reads shown once they have run this long, so quick ones never flash up. */
export const SHOW_AFTER_MS = 1500;

/** The reads to show at `now`, oldest first. */
export function visibleReads(reads: Read[], now: number, after = SHOW_AFTER_MS): Read[] {
  return reads.filter((r) => now - r.started >= after).sort((a, b) => a.started - b.started);
}

/** "12초", "2분 5초". */
export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? t("{p0}초", { p0: s }) : t("{p0}분 {p1}초", { p0: Math.floor(s / 60), p1: s % 60 });
}

function name(kind: string): string {
  switch (kind) {
    case 'graph': return t("그래프 읽는 중");
    case 'branch_explorer': return t("서버 브랜치와 기록 읽는 중");
    case 'branch_explorer_local': return t("작업본 브랜치 읽는 중");
    case 'revision_changes': return t("리비전 변경 내용 읽는 중");
    case 'file_history': return t("파일 기록 읽는 중");
    case 'file_audit': return t("줄별 기록 읽는 중");
    case 'merge_preview': return t("병합 미리보기 계산 중");
    default: return t("Lore에서 읽는 중");
  }
}

/** Long reads in progress: what each is, how long it has run, and a cancel button (Lore 0.16). */
export default function ReadsPanel() {
  const [reads, setReads] = useState<Read[]>([]);
  const [cancelling, setCancelling] = useState(new Set<number>());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const stop = listen<Read & { done: boolean }>('lore-read', (event) => {
      const { done, ...read } = event.payload;
      setReads((list) => (done ? list.filter((r) => r.id !== read.id) : [...list.filter((r) => r.id !== read.id), read]));
      if (done) setCancelling((set) => { const next = new Set(set); next.delete(read.id); return next; });
    });
    return () => {
      void stop.then((unlisten) => unlisten());
    };
  }, []);
  useEffect(() => {
    if (!reads.length) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [reads.length]);
  const shown = visibleReads(reads, now);
  if (!shown.length) return null;
  return (
    <section className="reads-panel" aria-label={t("진행 중인 읽기")} aria-live="polite">
      {shown.map((r) => (
        <div key={r.id} className="read-row">
          <span className="read-spin" aria-hidden="true" />
          <strong>{name(r.kind)}</strong>
          {r.detail && <span className="mono muted read-detail">{r.detail}</span>}
          <span className="muted read-time">{elapsed(now - r.started)}</span>
          <button
            className="ghost small-btn"
            disabled={cancelling.has(r.id)}
            title={t("이 읽기를 멈춥니다. 멈춘 화면은 다시 열거나 새로고침하면 다시 읽습니다")}
            onClick={() => {
              setCancelling((set) => new Set(set).add(r.id));
              invoke('cancel_read', { id: r.id }).catch(() => {});
            }}
          >
            {cancelling.has(r.id) ? t("취소하는 중…") : t("취소")}
          </button>
        </div>
      ))}
    </section>
  );
}
