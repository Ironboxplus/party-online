// Kokoro-82M-v1.1-zh 普通话音素前端单测：复韵母/鼻韵母精确音素、数字/小数/115、昵称字母、舌尖元音与词表合法性。
import { describe, expect, it } from 'vitest';
import { KOKORO_ZH_VOCAB, normalizeZhForKokoro, textToKokoroPhonemes, textToKokoroTokenIds } from '../src/lib/kokoro-zh-g2p';

describe('Kokoro-82M-v1.1-zh 普通话前端', () => {
  it('正确规范化整数（含 110..119）、小数、标点与含字母玩家昵称', () => {
    expect(normalizeZhForKokoro('第1天，大笔以2.5票出局！')).toBe('第一天, 大笔以二点五票出局!');
    expect(normalizeZhForKokoro('共115票')).toBe('共一百一十五票');
    expect(normalizeZhForKokoro('007号扣除-5分')).toBe('零零七号扣除负五分');
    expect(normalizeZhForKokoro('老K指认林夕')).toContain('老凯指认林夕');
  });

  it('精确映射复韵母、鼻韵母与儿化/零声母（天/黑/请/眼/昨/二/王/问/零/狼）', () => {
    expect(textToKokoroPhonemes('天')).toBe('ㄊ言1');
    expect(textToKokoroPhonemes('黑')).toBe('ㄏㄟ1');
    expect(textToKokoroPhonemes('请')).toBe('ㄑ应3');
    expect(textToKokoroPhonemes('眼')).toBe('言3');
    expect(textToKokoroPhonemes('昨')).toBe('ㄗ我2');
    expect(textToKokoroPhonemes('二')).toBe('ㄦ4');
    expect(textToKokoroPhonemes('王')).toBe('王2');
    expect(textToKokoroPhonemes('问')).toBe('文4');
    expect(textToKokoroPhonemes('狼')).toBe('ㄌㄤ2');
  });

  it('将完整中文法官台词转换为 Kokoro 词表内的合法编号且绝不混入 0 号填充符', () => {
    const ids = textToKokoroTokenIds('天黑请闭眼，$玩家$昨夜平安。');
    expect(ids.length).toBeGreaterThan(10);
    const validValues = new Set(Object.values(KOKORO_ZH_VOCAB));
    for (const id of ids) {
      expect(validValues.has(id)).toBe(true);
      expect(id).not.toBe(0);
    }
  });

  it('区分舌尖元音（zi/si -> ㄭ，zhi/shi -> 十）并正确处理 j/q/x/y 撮口呼', () => {
    expect(textToKokoroPhonemes('四')).toContain('ㄭ');
    expect(textToKokoroPhonemes('十')).toContain('十');
    expect(textToKokoroPhonemes('预')).toContain('ㄩ');
    expect(textToKokoroPhonemes('略')).toContain('月');
  });

  it('空串返回空数组，超长文本按上限截断', () => {
    expect(textToKokoroTokenIds('   ')).toEqual([]);
    const longIds = textToKokoroTokenIds('天黑请闭眼。'.repeat(200), 64);
    expect(longIds.length).toBeLessThanOrEqual(64);
  });
});
