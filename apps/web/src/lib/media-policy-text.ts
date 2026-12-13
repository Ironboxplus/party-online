// 服务端媒体策略原因 → 中文文案：语音胶囊徽标、开闭麦按钮说明与公屏聊天禁言横幅共用同一处映射。
// 语音观测层（@online/webrtc）只知道「服务端禁止发布」，不知道原因；原因以平台下发的 MediaPolicy.reason 为准。
import type { MediaPolicyReason } from '@online/shared';

export type ServerMuteKind = 'night' | 'dead' | 'host' | 'other';

export interface ServerMuteCopy {
  readonly kind: ServerMuteKind;
  /** 语音胶囊旁的短徽标。 */
  readonly badge: string;
  /** 麦克风按钮的无障碍说明。 */
  readonly micLabel: string;
  /** 诊断弹出层状态行与聊天面板横幅。 */
  readonly detail: string;
}

const COPY: Record<ServerMuteKind, ServerMuteCopy> = {
  night: {
    kind: 'night',
    badge: '夜晚全员禁言',
    micLabel: '夜晚服务端全员禁言',
    detail: '夜晚全员禁言：天亮后才能开麦和发送公屏消息',
  },
  dead: {
    kind: 'dead',
    badge: '亡灵观战静音 · 仅可收听',
    micLabel: '你已出局：亡灵观战静音，仅可收听',
    detail: '你已出局：亡灵观战静音，仅可收听语音和查看公屏，本局结束后恢复发言',
  },
  host: {
    kind: 'host',
    badge: '仅主机可发言',
    micLabel: '当前只有主机可以发言',
    detail: '当前只有主机可以发言，其他人仅可收听',
  },
  other: {
    kind: 'other',
    badge: '服务端禁言',
    micLabel: '服务端暂时禁止发言',
    detail: '服务端暂时禁止发言，稍后会自动恢复',
  },
};

export function serverMuteKindOf(reason: MediaPolicyReason | null | undefined): ServerMuteKind {
  switch (reason) {
    case 'NIGHT_MUTE':
      return 'night';
    case 'DEAD_SPECTATOR_MUTE':
      return 'dead';
    case 'STREAM_HOST_ONLY':
      return 'host';
    default:
      return 'other';
  }
}

/** 服务端禁止本人发言时的文案；reason 缺失（尚未收到策略）时按通用禁言处理。 */
export function serverMuteCopy(reason: MediaPolicyReason | null | undefined): ServerMuteCopy {
  return COPY[serverMuteKindOf(reason)];
}
