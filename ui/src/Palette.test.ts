import { describe, expect, it } from 'vitest';
import { matches, type PaletteItem } from './Palette';

const item = (label: string, detail?: string): PaletteItem => ({ id: label, group: '', label, detail, run: () => {} });

describe('찾기 일치', () => {
  it('모든 낱말이 이름이나 설명에 있어야 한다(대소문자 무시)', () => {
    expect(matches(item('r44 슬롯 드래그 판정 수정', 'kim · 4bc1db00'), '슬롯 KIM')).toBe(true);
    expect(matches(item('r44 슬롯 드래그 판정 수정', 'kim'), '슬롯 lee')).toBe(false);
  });
  it('빈 찾기는 모두 맞는다', () => {
    expect(matches(item('main'), '  ')).toBe(true);
  });
});
