import { describe, expect, it } from 'vitest';
import { blockedByLocalChanges, blockingFiles } from './BlockedDialog';
import type { ChangedFile } from './types';

const file = (path: string, action: string, directory = false): ChangedFile => ({ path, action, directory, staged: false, conflict: false, unresolved: false, resolution: '' } as ChangedFile);

describe('로컬 변경에 막힌 동기화·전환', () => {
  it('Lore의 로컬 수정 거부를 알아본다', () => {
    expect(blockedByLocalChanges('Local modifications prevent synchronization')).toBe(true);
    expect(blockedByLocalChanges('동기화 실패: Local modifications prevent switching branches')).toBe(true);
    expect(blockedByLocalChanges('branch not found: other')).toBe(false);
  });
  it('되돌릴 파일과 그대로 둘 새 파일을 나눈다', () => {
    const { reset, kept } = blockingFiles([file('a.txt', 'modify'), file('b.txt', 'delete'), file('c.txt', 'add'), file('Content', 'modify', true), file('d.txt', 'keep')]);
    expect(reset.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
    expect(kept.map((f) => f.path)).toEqual(['c.txt']);
  });
});
