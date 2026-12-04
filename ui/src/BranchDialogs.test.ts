import { describe, expect, it } from 'vitest';
import { unmergeableConflicts } from './BranchDialogs';
import type { MergePreview } from './types';

describe('unmergeableConflicts', () => {
  it('병합 불가 종류이면서 충돌인 파일만 센다', () => {
    const preview: MergePreview = {
      conflicts: 2,
      unmergeable: ['uasset'],
      files: [
        { path: 'Content/A.uasset', action: 'change', conflict: true, unmergeable: true },
        { path: 'Source/B.cpp', action: 'change', conflict: true, unmergeable: false },
        { path: 'Content/C.uasset', action: 'change', conflict: false, unmergeable: true },
      ],
    };
    expect(unmergeableConflicts(preview)).toBe(1);
  });
});
