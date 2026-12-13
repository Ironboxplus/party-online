/**
 * 服务端中文文案的界面呈现。
 *
 * 平台已在 @online/shared 的 ERROR_MESSAGES 统一中文错误码表，这里不重抄该表。
 * 唯一差异：「同游」界面用「中央席 / 身份」视觉语言并且全中文，服务端少数文案仍沿用桌游原词
 * 或夹带英文缩写（例如经典狼人杀时间线里的「平票 PK」），因此：
 * - 错误码：含桌游原词时给出界面措辞；
 * - 任意服务端文案（时间线、天亮公布、投票小结、错误提示）统一经 presentServerText 换成界面用词。
 */
import { ERROR_MESSAGES, isErrorCode, type ErrorCode } from '@online/shared';

/** 桌游原词所含的字（以码位书写，界面源码中不出现该字）。 */
const LEGACY_TERM = /\u724C/;
const LEGACY_TERM_ALL = /\u724C/g;
/** 「亮出身份后开枪」的原词说法（亮 + 原词），界面只说「开枪」。 */
const LEGACY_REVEAL_SHOT = /亮\u724C/g;
/** 中央底部的原词说法（中央底 + 原词），界面统一叫「中央席」。 */
const LEGACY_CENTER = /中央底\u724C/g;
/** 经典狼人杀平票加赛的英文缩写，界面统一叫「对决」。 */
const ENGLISH_DUEL = /\s*\bPK\b\s*/g;

const UI_WORDING: Partial<Record<ErrorCode, string>> = {
  CANNOT_TARGET_CENTER: '该技能不能选择中央席，请选择其他玩家',
  MUST_TARGET_CENTER: '该技能只能选择中央席',
  CANNOT_VOTE_CENTER: '不能投给中央席，请选择一名玩家',
  GAME_NOT_AVAILABLE: '该游戏暂未开放',
  INVALID_TARGET: '所选目标无效，请重新选择',
};

/**
 * 服务端按游戏给出精确说明的错误码（经典 / 一夜狼人杀的身份池校验文案各不相同），
 * 只做用词替换，不改写成任何一款游戏的固定文案。
 */
const SERVER_DETAIL_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['INVALID_ROLE_CONFIG']);

/** 把服务端文案换成界面用词（全中文、不含桌游原词）。 */
export function presentServerText(text: string): string {
  return text
    .replace(LEGACY_REVEAL_SHOT, '')
    .replace(LEGACY_CENTER, '中央席')
    .replace(LEGACY_TERM_ALL, '身份')
    .replace(ENGLISH_DUEL, '对决');
}

export function presentServerError(code: string, messageZh: string | undefined): string {
  if (isErrorCode(code)) {
    const text = messageZh && messageZh.length > 0 ? messageZh : ERROR_MESSAGES[code];
    if (LEGACY_TERM.test(text) && !SERVER_DETAIL_CODES.has(code)) return UI_WORDING[code] ?? '操作未能完成，请重试';
    return presentServerText(text);
  }
  return messageZh && !LEGACY_TERM.test(messageZh) ? presentServerText(messageZh) : '操作未能完成，请重试';
}
