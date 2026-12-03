import { describe, expect, it } from 'vitest';
import { revertConflicts } from './RevertDialog';

describe('되돌리기 충돌', () => {
  it('충돌한 파일 목록을 읽는다', () => {
    expect(revertConflicts('conflicts:a.txt\nContent/B.uasset')).toEqual(['a.txt', 'Content/B.uasset']);
  });
  it('충돌이 아닌 오류는 null', () => {
    expect(revertConflicts('revert failed: status 3')).toBeNull();
  });
});
