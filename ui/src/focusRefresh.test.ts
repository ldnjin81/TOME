import { describe, expect, it } from 'vitest';
import { mergeRefreshed, refreshDue } from './focusRefresh';
import type { ChangedFile, Status } from './types';

const file = (path: string) => ({ path, action: 'modify' }) as ChangedFile;
const shown: Status = { branch_id: 'b', branch_name: 'main', revision: 'r3', revision_number: 3, remote_number: 4, local_ahead: false, remote_ahead: true, merging: '', files: [file('a')] };
/** 오프라인 상태에는 서버 쪽 값이 없다. */
const read = (change: Partial<Status>): Status => ({ ...shown, remote_number: 0, remote_ahead: false, files: [file('a')], ...change });

describe('refreshDue', () => {
  it('처음이거나 충분히 지났을 때만', () => {
    expect(refreshDue(0, null)).toBe(true);
    expect(refreshDue(4999, { ended: 0, took: 10 })).toBe(false);
    expect(refreshDue(5000, { ended: 0, took: 10 })).toBe(true);
  });

  it('스캔이 오래 걸리는 작업본은 더 오래 쉰다', () => {
    expect(refreshDue(20_000, { ended: 0, took: 3000 })).toBe(false);
    expect(refreshDue(30_000, { ended: 0, took: 3000 })).toBe(true);
  });
});

describe('mergeRefreshed', () => {
  it('바뀐 것이 없으면 화면의 상태를 그대로 쓴다', () => {
    const merged = mergeRefreshed(shown, read({}));
    expect(merged.kind).toBe('same');
    expect(merged.status).toBe(shown);
  });

  it('파일만 바뀌면 서버 쪽 값은 남긴다', () => {
    const merged = mergeRefreshed(shown, read({ files: [file('a'), file('b')] }));
    expect(merged.kind).toBe('files');
    expect(merged.status).toMatchObject({ remote_number: 4, remote_ahead: true });
    expect(merged.status.files).toHaveLength(2);
    expect(mergeRefreshed(shown, read({ merging: 'r9' })).kind).toBe('files');
  });

  it('브랜치·리비전·push 여부가 바뀌면 히스토리도 다시 읽는다', () => {
    for (const change of [{ branch_id: 'f' }, { revision: 'r4' }, { local_ahead: true }]) expect(mergeRefreshed(shown, read(change)).kind).toBe('history');
  });
});
