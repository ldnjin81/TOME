import type { Status } from './types';

/** 창으로 돌아왔을 때 새로고침을 이보다 자주 하지 않는다(ms). */
const MIN_GAP = 5000;
/** 큰 작업본에서 스캔만 하고 있지 않도록, 지난 스캔이 걸린 시간의 이만큼은 쉰다. */
const REST = 10;

/** 지난 스캔(끝난 시각과 걸린 시간, ms) 뒤로 다시 스캔할 때가 됐는가. */
export function refreshDue(now: number, last: { ended: number; took: number } | null): boolean {
  return !last || now - last.ended >= Math.max(MIN_GAP, last.took * REST);
}

/**
 * 오프라인으로 읽은 상태를 지금 화면의 상태에 합친다. 서버 쪽 값은 오프라인 상태가 모르므로 남긴다.
 * 'same': 바뀐 것 없음, 'files': 변경 목록 등만 바뀜, 'history': 브랜치·리비전이 바뀌어 히스토리도 다시 읽어야 함.
 */
export function mergeRefreshed(shown: Status, read: Status): { kind: 'same' | 'files' | 'history'; status: Status } {
  if (read.branch_id !== shown.branch_id || read.revision !== shown.revision || read.local_ahead !== shown.local_ahead) return { kind: 'history', status: read };
  const status = { ...read, remote_number: shown.remote_number, remote_ahead: shown.remote_ahead };
  const same = read.merging === shown.merging && JSON.stringify(read.files) === JSON.stringify(shown.files);
  return same ? { kind: 'same', status: shown } : { kind: 'files', status };
}
