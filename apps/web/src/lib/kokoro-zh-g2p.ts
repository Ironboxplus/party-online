// 端侧 Kokoro-82M-v1.1-zh 普通话音素前端（G2P）：
// 复用 hexgrad/misaki zh_frontend.py 的声韵母映射与词表编号，配合 pinyin-pro 将任意中文文本
//（含数字、小数与自定义玩家昵称）转换为 Kokoro-82M-v1.1-zh-ONNX 可直接推理的 token ID 序列。
import { pinyin } from 'pinyin-pro';

/** Kokoro-82M-v1.1-zh-ONNX tokenizer.json 完整 172 项词表。 */
export const KOKORO_ZH_VOCAB: Readonly<Record<string, number>> = {
  $: 0,
  ';': 1,
  ':': 2,
  ',': 3,
  '.': 4,
  '!': 5,
  '?': 6,
  '/': 7,
  '—': 9,
  '…': 10,
  '"': 11,
  '(': 12,
  ')': 13,
  '“': 14,
  '”': 15,
  ' ': 16,
  '̃': 17,
  ʣ: 18,
  ʥ: 19,
  ʦ: 20,
  ʨ: 21,
  'ᵝ': 22,
  ㄓ: 23,
  A: 24,
  I: 25,
  ㄅ: 30,
  O: 31,
  ㄆ: 32,
  Q: 33,
  R: 34,
  S: 35,
  T: 36,
  ㄇ: 37,
  ㄈ: 38,
  W: 39,
  ㄉ: 40,
  Y: 41,
  'ᵊ': 42,
  a: 43,
  b: 44,
  c: 45,
  d: 46,
  e: 47,
  f: 48,
  ㄊ: 49,
  h: 50,
  i: 51,
  j: 52,
  k: 53,
  l: 54,
  m: 55,
  n: 56,
  o: 57,
  p: 58,
  q: 59,
  r: 60,
  s: 61,
  t: 62,
  u: 63,
  v: 64,
  w: 65,
  x: 66,
  y: 67,
  z: 68,
  ɑ: 69,
  ɐ: 70,
  ɒ: 71,
  æ: 72,
  ㄋ: 73,
  ㄌ: 74,
  β: 75,
  ɔ: 76,
  ɕ: 77,
  ç: 78,
  ㄍ: 79,
  ɖ: 80,
  ð: 81,
  ʤ: 82,
  ə: 83,
  ㄎ: 84,
  ㄦ: 85,
  ɛ: 86,
  ɜ: 87,
  ㄏ: 88,
  ㄐ: 89,
  ɟ: 90,
  ㄑ: 91,
  ɡ: 92,
  ㄒ: 93,
  ㄔ: 94,
  ㄕ: 95,
  ㄗ: 96,
  ㄘ: 97,
  ㄙ: 98,
  月: 99,
  ㄚ: 100,
  ɨ: 101,
  ɪ: 102,
  ʝ: 103,
  ㄛ: 104,
  ㄝ: 105,
  ㄞ: 106,
  ㄟ: 107,
  ㄠ: 108,
  ㄡ: 109,
  ɯ: 110,
  ɰ: 111,
  ŋ: 112,
  ɳ: 113,
  ɲ: 114,
  ɴ: 115,
  ø: 116,
  ㄢ: 117,
  ɸ: 118,
  θ: 119,
  œ: 120,
  ㄣ: 121,
  ㄤ: 122,
  ɹ: 123,
  ㄥ: 124,
  ɾ: 125,
  ㄖ: 126,
  ㄧ: 127,
  ʁ: 128,
  ɽ: 129,
  ʂ: 130,
  ʃ: 131,
  ʈ: 132,
  ʧ: 133,
  ㄨ: 134,
  ʊ: 135,
  ʋ: 136,
  ㄩ: 137,
  ʌ: 138,
  ɣ: 139,
  ㄜ: 140,
  'ㄭ': 141,
  χ: 142,
  ʎ: 143,
  十: 144,
  压: 145,
  言: 146,
  ʒ: 147,
  ʔ: 148,
  阳: 149,
  要: 150,
  阴: 151,
  应: 152,
  用: 153,
  又: 154,
  中: 155,
  'ˈ': 156,
  'ˌ': 157,
  'ː': 158,
  穵: 159,
  外: 160,
  万: 161,
  ʰ: 162,
  王: 163,
  ʲ: 164,
  为: 165,
  文: 166,
  瓮: 167,
  我: 168,
  '3': 169,
  '5': 170,
  '1': 171,
  '2': 172,
  '4': 173,
  元: 175,
  云: 176,
  ᵻ: 177,
};

/** 声母 -> Kokoro-v1.1-zh 音素符。 */
const INITIAL_MAP: Readonly<Record<string, string>> = {
  b: 'ㄅ',
  p: 'ㄆ',
  m: 'ㄇ',
  f: 'ㄈ',
  d: 'ㄉ',
  t: 'ㄊ',
  n: 'ㄋ',
  l: 'ㄌ',
  g: 'ㄍ',
  k: 'ㄎ',
  h: 'ㄏ',
  j: 'ㄐ',
  q: 'ㄑ',
  x: 'ㄒ',
  zh: 'ㄓ',
  ch: 'ㄔ',
  sh: 'ㄕ',
  r: 'ㄖ',
  z: 'ㄗ',
  c: 'ㄘ',
  s: 'ㄙ',
};

/** 韵母 -> Kokoro-v1.1-zh 音素符（独立成表，杜绝嗯/噷等鼻音叹词误查声母表）。 */
const FINAL_MAP: Readonly<Record<string, string>> = {
  a: 'ㄚ',
  o: 'ㄛ',
  e: 'ㄜ',
  ie: 'ㄝ',
  ai: 'ㄞ',
  ei: 'ㄟ',
  ao: 'ㄠ',
  ou: 'ㄡ',
  an: 'ㄢ',
  en: 'ㄣ',
  ang: 'ㄤ',
  eng: 'ㄥ',
  er: 'ㄦ',
  i: 'ㄧ',
  u: 'ㄨ',
  v: 'ㄩ',
  ii: 'ㄭ',
  iii: '十',
  ve: '月',
  ia: '压',
  ian: '言',
  iang: '阳',
  iao: '要',
  in: '阴',
  ing: '应',
  iong: '用',
  iou: '又',
  ong: '中',
  ua: '穵',
  uai: '外',
  uan: '万',
  uang: '王',
  uei: '为',
  uen: '文',
  ueng: '瓮',
  uo: '我',
  van: '元',
  vn: '云',
};

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'] as const;

/** 常见拉丁字母读音近似（用于包含英文的昵称如「老K」「Player1」）。 */
const LETTER_ZH: Readonly<Record<string, string>> = {
  A: '诶',
  B: '必',
  C: '西',
  D: '迪',
  E: '伊',
  F: '艾夫',
  G: '吉',
  H: '艾尺',
  I: '艾',
  J: '杰',
  K: '凯',
  L: '艾尔',
  M: '艾姆',
  N: '恩',
  O: '欧',
  P: '皮',
  Q: '丘',
  R: '阿',
  S: '艾斯',
  T: '提',
  U: '优',
  V: '维',
  W: '达布留',
  X: '艾克斯',
  Y: '歪',
  Z: '贼',
};

function intToZh(n: number, nested = false): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 10) return CN_DIGITS[n] ?? '';
  if (n < 20) {
    if (nested) return `一十${n === 10 ? '' : CN_DIGITS[n - 10]}`;
    return n === 10 ? '十' : `十${CN_DIGITS[n - 10]}`;
  }
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const ones = n % 10;
    return `${CN_DIGITS[tens]}十${ones === 0 ? '' : CN_DIGITS[ones]}`;
  }
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const rest = n % 100;
    if (rest === 0) return `${CN_DIGITS[h]}百`;
    if (rest < 10) return `${CN_DIGITS[h]}百零${CN_DIGITS[rest]}`;
    return `${CN_DIGITS[h]}百${intToZh(rest, true)}`;
  }
  return String(n)
    .split('')
    .map((d) => CN_DIGITS[Number(d)] ?? d)
    .join('');
}

/** 规范化数字、小数、标点与少量拉丁字母昵称，便于普通话 G2P。 */
export function normalizeZhForKokoro(raw: string): string {
  let text = raw.trim();
  if (!text) return '';
  // 负数前缀
  text = text.replace(/-(\d)/g, '负$1');
  // 小数（例如 1.5 票、2.5 票）
  text = text.replace(/(\d+)\.(\d+)/g, (_m, a: string, b: string) => {
    const frac = b
      .split('')
      .map((d) => CN_DIGITS[Number(d)] ?? d)
      .join('');
    return `${intToZh(Number(a))}点${frac}`;
  });
  // 前导零编号（如 007 -> 零零七）与普通整数
  text = text.replace(/\d+/g, (m) =>
    m.length > 1 && m.startsWith('0')
      ? m
          .split('')
          .map((d) => CN_DIGITS[Number(d)] ?? d)
          .join('')
      : intToZh(Number(m)),
  );
  // 短拉丁昵称字母转中文近音（防止丢失玩家名字）
  text = text.replace(/[A-Za-z]/g, (ch) => LETTER_ZH[ch.toUpperCase()] ?? '');
  // 标点映射（对齐 misaki/zh.py）
  text = text
    .replace(/[、，]/g, ', ')
    .replace(/[。．]/g, '. ')
    .replace(/！/g, '! ')
    .replace(/：/g, ': ')
    .replace(/；/g, '; ')
    .replace(/？/g, '? ')
    .replace(/[「【《]/g, ' “')
    .replace(/[」】》]/g, '” ')
    .replace(/（/g, ' (')
    .replace(/）/g, ') ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

/** 将 pinyin-pro 的单个完整韵母规范化为 PaddleSpeech / misaki 的标准韵母键。 */
function normalizeFinal(initial: string, rawFinal: string): string {
  let f = rawFinal.replace(/\d+$/g, '').replace(/ü/g, 'v');
  // j/q/x/y 后的 u 实际为 v（ju/qu/xu/yu/juan/jun/jue）
  if (initial === 'j' || initial === 'q' || initial === 'x' || initial === 'y') {
    if (f === 'u') f = 'v';
    else if (f === 'ue') f = 've';
    else if (f === 'uan') f = 'van';
    else if (f === 'un') f = 'vn';
  }
  // 鼻音叹词规范化（嗯/噷/呣/欸）
  if (f === 'ng' || f === 'g' || f === 'n' || f === 'm') return 'en';
  if (f === 'ê') return 'e';
  // 零声母 y/w 还原
  if (initial === 'y') {
    if (f === 'a') f = 'ia';
    else if (f === 'o') f = 'o';
    else if (f === 'e') f = 'ie';
    else if (f === 'ao') f = 'iao';
    else if (f === 'ou') f = 'iou';
    else if (f === 'an') f = 'ian';
    else if (f === 'in') f = 'in';
    else if (f === 'ang') f = 'iang';
    else if (f === 'ing') f = 'ing';
    else if (f === 'ong') f = 'iong';
    else if (f === 'i') f = 'i';
  } else if (initial === 'w') {
    if (f === 'a') f = 'ua';
    else if (f === 'o') f = 'uo';
    else if (f === 'ai') f = 'uai';
    else if (f === 'ei') f = 'uei';
    else if (f === 'an') f = 'uan';
    else if (f === 'en') f = 'uen';
    else if (f === 'ang') f = 'uang';
    else if (f === 'eng') f = 'ueng';
    else if (f === 'u') f = 'u';
  }
  // 省写还原（iu -> iou, ui -> uei, un -> uen）
  if (f === 'iu') f = 'iou';
  else if (f === 'ui') f = 'uei';
  else if (f === 'un') f = 'uen';
  // 舌尖元音区分（zi/ci/si -> ii；zhi/chi/shi/ri -> iii）
  if (f === 'i') {
    if (initial === 'z' || initial === 'c' || initial === 's') f = 'ii';
    else if (initial === 'zh' || initial === 'ch' || initial === 'sh' || initial === 'r') f = 'iii';
  }
  return f;
}

const VALID_INITIALS = new Set([
  'b', 'p', 'm', 'f', 'd', 't', 'n', 'l', 'g', 'k', 'h',
  'j', 'q', 'x', 'zh', 'ch', 'sh', 'r', 'z', 'c', 's',
]);

/** 允许透传的非中文安全标点集合（严格排除词表 0 号填充符 '$'）。 */
const SAFE_PUNCT = new Set([';', ':', ',', '.', '!', '?', '—', '…', '"', '(', ')', '“', '”', ' ']);

/** 将普通话句子转换为 Kokoro-82M-v1.1-zh 音素字符串。 */
export function textToKokoroPhonemes(text: string): string {
  const normalized = normalizeZhForKokoro(text);
  if (!normalized) return '';
  // toneType: 'none' 保留完整无数字韵母 item.final（如 ian / ei / ing / uo / er），同时 item.num 仍给出 1..4 声调
  const items = pinyin(normalized, { type: 'all', toneType: 'none', nonZh: 'consecutive' });
  const parts: string[] = [];

  for (const item of items) {
    if (!item.isZh) {
      for (const ch of item.origin) {
        if (SAFE_PUNCT.has(ch) && ch in KOKORO_ZH_VOCAB) parts.push(ch);
      }
      continue;
    }
    const rawInitial = item.initial || '';
    const fullFinal = item.final || '';
    const tone = item.num >= 1 && item.num <= 4 ? String(item.num) : '5';

    const mappedFinal = normalizeFinal(rawInitial, fullFinal);
    const out: string[] = [];
    if (VALID_INITIALS.has(rawInitial)) {
      const sym = INITIAL_MAP[rawInitial];
      if (sym) out.push(sym);
    }
    const fSym = FINAL_MAP[mappedFinal];
    if (fSym) {
      out.push(fSym, tone);
    }
    if (out.length > 0) parts.push(out.join(''));
  }

  return parts.join('');
}

/** 转为 Kokoro ONNX 的 `input_ids`（不含首尾 0，调用方前后补 0）。 */
export function textToKokoroTokenIds(text: string, maxTokens = 508): number[] {
  const phonemes = textToKokoroPhonemes(text);
  const ids: number[] = [];
  for (const ch of phonemes) {
    const id = KOKORO_ZH_VOCAB[ch];
    if (id !== undefined) {
      ids.push(id);
      if (ids.length >= maxTokens) break;
    }
  }
  return ids;
}
