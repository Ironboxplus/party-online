/**
 * 时间线事件的图标与强调色：趋势图竖线标记与事件时间线共用，保证同一事件处处同形同色。
 */
import type { DashboardTimelineEventKind } from '@online/webrtc';
import { ArrowLeftRight, CheckCircle2, Mic, Moon, RotateCw, Route, Server, Shuffle, type LucideIcon } from 'lucide-react';
import { STATUS_COLORS } from './types';

export interface EventStyle {
  readonly icon: LucideIcon;
  readonly color: string;
}

export const EVENT_STYLES: Readonly<Record<DashboardTimelineEventKind, EventStyle>> = {
  'ice-reselected': { icon: Shuffle, color: '#9fb4d8' },
  downgrade: { icon: Server, color: STATUS_COLORS.warn },
  upgrade: { icon: ArrowLeftRight, color: STATUS_COLORS.good },
  reconnecting: { icon: RotateCw, color: STATUS_COLORS.warn },
  reconnected: { icon: CheckCircle2, color: STATUS_COLORS.good },
  'night-mute': { icon: Moon, color: STATUS_COLORS.nightlock },
  'open-mic': { icon: Mic, color: STATUS_COLORS.good },
  'route-change': { icon: Route, color: '#cfcac0' },
};
