/**
 * 全平台统一中文错误码与用户文案词典。
 *
 * 所有发往客户端或面向用户的错误必须通过本表映射为中文，绝不直接透传英文上游错误。
 */

export const ERROR_CODES = [
  'INVALID_MESSAGE',
  'UNAUTHORIZED',
  'ROOM_NOT_FOUND',
  'ROOM_FULL',
  'GAME_ALREADY_STARTED',
  'GAME_NOT_AVAILABLE',
  'NICKNAME_INVALID',
  'NICKNAME_TAKEN',
  'RECONNECT_TOKEN_MISMATCH',
  'HOST_ONLY',
  'NOT_IN_ROOM',
  'INVALID_PLAYER_COUNT',
  'PLAYERS_NOT_READY',
  'INVALID_ROLE_CONFIG',
  'INVALID_PHASE',
  'STALE_ROUND',
  'STALE_PHASE',
  'NOT_ELIGIBLE_ACTOR',
  'ACTION_ALREADY_SUBMITTED',
  'WRONG_ACTION_TYPE',
  'INVALID_TARGET',
  'CANNOT_TARGET_SELF',
  'CANNOT_TARGET_CENTER',
  'MUST_TARGET_CENTER',
  'TARGETS_MUST_BE_DISTINCT',
  'CANNOT_VOTE_SELF',
  'CANNOT_VOTE_CENTER',
  'VOTE_ALREADY_SUBMITTED',
  'VOICE_NOT_CONFIGURED',
  'VOICE_TOKEN_FAILED',
  'CHAT_MUTED',
  'PLAYER_DEAD',
  'FORBIDDEN',
  'RATE_LIMITED',
  'SERVER_BUSY',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_MESSAGES: Record<ErrorCode, string> = {
  INVALID_MESSAGE: '请求格式不正确，请重试',
  UNAUTHORIZED: '身份凭证无效或已失效，请重新加入房间',
  ROOM_NOT_FOUND: '未找到该房间，请核对 4 位房间码',
  ROOM_FULL: '房间人数已满，暂时无法加入',
  GAME_ALREADY_STARTED: '对局已经开始，无法加入新玩家',
  GAME_NOT_AVAILABLE: '该游戏暂未开放，当前仅支持三人一夜狼人杀',
  NICKNAME_INVALID: '昵称需为 1 至 16 个字符，且不能全为空白',
  NICKNAME_TAKEN: '该昵称已被房间内其他玩家使用，请更换昵称',
  RECONNECT_TOKEN_MISMATCH: '恢复凭证不匹配，无法接管该玩家座位',
  HOST_ONLY: '只有房主可以执行此操作',
  NOT_IN_ROOM: '你当前不在任何房间中',
  INVALID_PLAYER_COUNT: '需要恰好 3 位玩家才能开始对局',
  PLAYERS_NOT_READY: '请等待所有玩家准备就绪后再开始对局',
  INVALID_ROLE_CONFIG: '当前角色牌组配置不合法，需配置 6 张基础牌且至少包含 1 张狼人',
  INVALID_PHASE: '当前游戏阶段不允许执行此操作',
  STALE_ROUND: '该操作属于已结束的对局轮次，已自动忽略',
  STALE_PHASE: '当前夜晚阶段已切换，该操作已过期',
  NOT_ELIGIBLE_ACTOR: '当前夜晚阶段不属于你的行动窗口',
  ACTION_ALREADY_SUBMITTED: '本回合你已完成行动，不能重复提交',
  WRONG_ACTION_TYPE: '当前角色无法执行该夜晚技能',
  INVALID_TARGET: '所选目标无效，请重新选择',
  CANNOT_TARGET_SELF: '不能选择自己作为该技能的目标',
  CANNOT_TARGET_CENTER: '该技能不能选择中央底牌，请选择其他玩家',
  MUST_TARGET_CENTER: '该技能必须选择中央底牌',
  TARGETS_MUST_BE_DISTINCT: '必须选择两个不同的目标',
  CANNOT_VOTE_SELF: '规则禁止投票给自己，请选择其他玩家',
  CANNOT_VOTE_CENTER: '规则禁止投票给中央底牌，请选择一名玩家',
  VOTE_ALREADY_SUBMITTED: '你已完成本局投票，不能重复修改',
  VOICE_NOT_CONFIGURED: '服务端暂未配置语音服务，游戏对局不受影响',
  VOICE_TOKEN_FAILED: '语音令牌签发失败，请稍后重试',
  CHAT_MUTED: '当前阶段或出局状态下已禁言，无法发送公屏消息',
  PLAYER_DEAD: '你已出局，无法执行存活玩家操作',
  FORBIDDEN: '当前状态下无权执行此操作',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  SERVER_BUSY: '当前服务器房间数已达上限，请稍后再试',
  INTERNAL_ERROR: '服务器处理请求时出现异常，请稍后重试',
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return (
    typeof value === 'string' &&
    (ERROR_CODES as readonly string[]).includes(value)
  );
}

export function getErrorMessage(code: ErrorCode): string {
  return ERROR_MESSAGES[code];
}
