/**
 * 服务端中文文案的界面呈现。
 *
 * 平台已在 @online/shared 的 ERROR_MESSAGES 统一中文错误码表，这里不重抄该表。
 * 唯一差异：「同游」界面用「封印 / 身份」视觉语言，服务端少数狼人杀文案仍沿用桌游原词，
 * 因此仅对这几个错误码给出界面措辞；其余错误一律原样展示服务端 messageZh。
 */
import { ERROR_MESSAGES, isErrorCode, type ErrorCode } from '@online/shared';

/** 桌游原词所含的字（以码位书写，界面源码中不出现该字）。 */
const LEGACY_TERM = /\u724C/;

const UI_WORDING: Partial<Record<ErrorCode, string>> = {
  CANNOT_TARGET_CENTER: '该技能不能选择中央封印，请选择其他玩家',
  MUST_TARGET_CENTER: '该技能只能选择中央封印',
  CANNOT_VOTE_CENTER: '不能投给中央封印，请选择一名玩家',
  INVALID_ROLE_CONFIG: '当前身份池配置不合法，需要 6 个基础身份且至少包含 1 个狼人',
  GAME_NOT_AVAILABLE: '该游戏暂未开放',
  INVALID_TARGET: '所选目标无效，请重新选择',
};

export function presentServerError(code: string, messageZh: string | undefined): string {
  if (isErrorCode(code)) {
    const text = messageZh && messageZh.length > 0 ? messageZh : ERROR_MESSAGES[code];
    if (LEGACY_TERM.test(text)) return UI_WORDING[code] ?? '操作未能完成，请重试';
    return text;
  }
  return messageZh && !LEGACY_TERM.test(messageZh) ? messageZh : '操作未能完成，请重试';
}
