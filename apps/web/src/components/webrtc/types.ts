/**
 * 实时监控台共用的界面类型与中文文案映射（候选类型、传输协议、健康判读、链路路径）。
 * 仅类型与常量，供语音胶囊（首屏）做类型引用而不牵连监控台分包。
 */
import type { AudioHealthReading, TransportPath } from '@online/webrtc';

/** 房内成员在监控台中的展示信息。 */
export interface DashboardMember {
  readonly playerId: string;
  readonly nickname: string;
  readonly color: string;
  readonly isConnected: boolean;
}

/** 趋势图双色系列（已用可视化调色校验脚本在深色底面上验证：明度带、色度、色觉障碍分离度、对比度均通过）。 */
export const SERIES_COLORS = {
  /** 下行（接收）：夜空青 */
  receive: '#2f9cc8',
  /** 上行（发送）：玫瑰 */
  send: '#d06a9e',
} as const;

/** 状态色：只表达健康判读，且总与图标、文字同时出现。 */
export const STATUS_COLORS = {
  good: '#3ddc97',
  warn: '#e0a84a',
  bad: '#e06a55',
  idle: 'rgba(207,202,192,0.45)',
  nightlock: '#8f7ae0',
} as const;

const CANDIDATE_LABELS_ZH: Readonly<Record<string, string>> = {
  host: '本地候选',
  srflx: '穿透候选',
  prflx: '对端反射',
  relay: 'TURN',
};

export function candidateLabelZh(type: string | null): string {
  if (type === null) return '—';
  return CANDIDATE_LABELS_ZH[type] ?? '其他候选';
}

export function protocolLabel(protocol: string | null): string {
  if (protocol === null) return '—';
  return protocol === 'udp' || protocol === 'tcp' || protocol === 'tls' ? protocol.toUpperCase() : '其他';
}

export const PATH_LABELS_ZH: Readonly<Record<TransportPath, string>> = {
  direct: '直连',
  relay: '中转',
  unknown: '连接中',
};

export const READING_LABELS_ZH: Readonly<Record<AudioHealthReading, string>> = {
  healthy: '良好',
  degraded: '告警',
  unknown: '待测',
};

/** 「直连 · 本地候选 · UDP」式的路径胶囊文案；完全缺测时返回「连接中」。 */
export function pathChipText(path: TransportPath, candidateType: string | null, protocol: string | null): string {
  if (path === 'unknown' && candidateType === null && protocol === null) return PATH_LABELS_ZH.unknown;
  return [PATH_LABELS_ZH[path], candidateLabelZh(candidateType), protocolLabel(protocol)].join(' · ');
}

export function formatClock(at: number): string {
  const d = new Date(at);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
