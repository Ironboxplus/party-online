/**
 * 统一用户文本清洗与规范化工具。
 *
 * 目的：防零宽字符（如 U+200B）、双向文本控制符（BiDi Override U+202E 等）
 * 及其他 Unicode 格式/控制字符绕过昵称查重、猜词匹配与防剧透打码。
 */

const INVISIBLE_FORMAT_AND_CONTROL_RE = /[\p{Cf}\p{Cc}]/gu;
const MULTI_WHITESPACE_RE = /\s+/g;

/**
 * 对用户输入文本执行 NFKC 规范化，剥离所有 Unicode 格式符（Cf，含零宽字符与 BiDi 控制符）
 * 与控制字符（Cc），并将连续空白折叠为单个空格后去首尾空白。
 */
export function normalizeUserText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(INVISIBLE_FORMAT_AND_CONTROL_RE, '')
    .replace(MULTI_WHITESPACE_RE, ' ')
    .trim();
}

/**
 * 用于昵称唯一性比对的规范化键（大小写不敏感、免疫零宽与 BiDi 伪装）。
 */
export function normalizeComparableKey(raw: string): string {
  return normalizeUserText(raw).toLowerCase();
}

/**
 * 用于猜词匹配与防剧透子串检测的紧凑规范化键（剥离隐形字符与一切空白，大小写不敏感）。
 */
export function normalizeCompactAnswer(raw: string): string {
  return normalizeUserText(raw).replace(MULTI_WHITESPACE_RE, '').toLowerCase();
}
