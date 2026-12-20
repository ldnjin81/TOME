import { describe, expect, it } from 'vitest';
import { setLanguage } from './i18n';
import { elapsed, visibleReads } from './ReadsPanel';

describe('오래 걸리는 읽기', () => {
  it('잠깐 끝나는 읽기는 보이지 않고, 오래된 것부터 보인다', () => {
    const reads = [
      { id: 1, kind: 'graph', detail: '', started: 9_000 },
      { id: 2, kind: 'file_history', detail: 'a.txt', started: 5_000 },
      { id: 3, kind: 'file_audit', detail: 'b.txt', started: 9_900 },
    ];
    expect(visibleReads(reads, 10_000).map((r) => r.id)).toEqual([2]);
    expect(visibleReads(reads, 12_000).map((r) => r.id)).toEqual([2, 1, 3]);
  });
  it('걸린 시간을 초와 분으로 쓴다', () => {
    setLanguage('ko');
    expect(elapsed(12_400)).toBe('12초');
    expect(elapsed(125_000)).toBe('2분 5초');
    setLanguage('en');
    expect(elapsed(125_000)).toBe('2 min 5 s');
    setLanguage('');
  });
});
