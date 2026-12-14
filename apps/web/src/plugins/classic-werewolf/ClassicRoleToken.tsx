// 经典狼人杀圆形身份纹章：复用一夜狼人杀的月石底盘（RoleDisc）与狼人 / 预言家 / 猎人 / 村民图形，
// 只补女巫（解药 + 毒药双瓶）与守卫（星盾）两枚新图形；神职统一用金色双环 + 四芒星外环。
import { CLASSIC_ROLE_DICTIONARY, type ClassicRoleId } from '@online/shared';
import type { ReactElement } from 'react';
import { GOLD, INK, MOON, ROLE_ART, RoleDisc, WOLF, type RimKind } from '../werewolf/RoleToken';

function Witch() {
  return (
    <g>
      {/* 解药：圆肚瓶 + 绿色药液 */}
      <path d="M14 26 h10 v5 c5 2 8 6 8 11 c0 7 -6 12 -13 12 s-13 -5 -13 -12 c0 -5 3 -9 8 -11 z" fill="#f3efe4" stroke={INK} strokeWidth={2} strokeLinejoin="round" />
      <path d="M8.4 44 c2 -2 6 -3 10.6 -3 s8.6 1 10.6 3 c-0.6 5 -5 8.6 -10.6 8.6 s-10 -3.6 -10.6 -8.6 z" fill="#5fae7e" />
      <rect x={13} y={21} width={12} height={5} rx={1.6} fill={GOLD} stroke={INK} strokeWidth={1.6} />
      <path d="M17 36 l2 -3 l2 3" stroke="#fffaf0" strokeWidth={1.4} fill="none" strokeLinecap="round" />
      {/* 毒药：细颈瓶 + 紫色药液 + 骷髅点 */}
      <path d="M41 14 h8 v9 c4 2 7 6 7 11 v12 c0 4 -3 7 -7 7 h-8 c-4 0 -7 -3 -7 -7 v-12 c0 -5 3 -9 7 -11 z" fill="#f3efe4" stroke={INK} strokeWidth={2} strokeLinejoin="round" />
      <path d="M34.6 38 h20.8 v8 c0 3.4 -2.6 6 -6 6 h-8.8 c-3.4 0 -6 -2.6 -6 -6 z" fill="#7d4fa8" />
      <rect x={40} y={9.5} width={10} height={5} rx={1.6} fill={WOLF} stroke={INK} strokeWidth={1.6} />
      <circle cx={42.6} cy={43.6} r={1.5} fill="#fffaf0" />
      <circle cx={47.4} cy={43.6} r={1.5} fill="#fffaf0" />
      <path d="M43 48 h4" stroke="#fffaf0" strokeWidth={1.3} strokeLinecap="round" />
    </g>
  );
}

function Guard() {
  return (
    <g>
      {/* 星盾：盾形 + 月色内纹 + 金色四芒星 */}
      <path d="M32 7 L52 14 V30 C52 43 43 52 32 57 C21 52 12 43 12 30 V14 Z" fill="#f3efe4" stroke={INK} strokeWidth={2.2} strokeLinejoin="round" />
      <path d="M32 12.5 L47 17.8 V30 C47 40 40.4 47.2 32 51.4 C23.6 47.2 17 40 17 30 V17.8 Z" fill={MOON} opacity={0.85} />
      <path d="M32 20 L34.6 29.4 L44 32 L34.6 34.6 L32 44 L29.4 34.6 L20 32 L29.4 29.4 Z" fill={GOLD} stroke={INK} strokeWidth={1.2} strokeLinejoin="round" />
    </g>
  );
}

export const CLASSIC_ROLE_ART: Record<ClassicRoleId, () => ReactElement> = {
  WEREWOLF: ROLE_ART.WEREWOLF,
  SEER: ROLE_ART.SEER,
  WITCH: Witch,
  HUNTER: ROLE_ART.HUNTER,
  GUARD: Guard,
  VILLAGER: ROLE_ART.VILLAGER,
};

export function classicRimOf(role: ClassicRoleId): RimKind {
  const cat = CLASSIC_ROLE_DICTIONARY[role].category;
  return cat === 'WEREWOLF' ? 'wolf' : cat === 'GOD' ? 'god' : 'village';
}

/** showLabel 时在底边叠中文名签（复用 RoleDisc 的名签，超小尺寸自动不叠）。 */
export function ClassicRoleToken({ role, size = 48, className, showLabel }: { role: ClassicRoleId; size?: number; className?: string; showLabel?: boolean }) {
  const Art = CLASSIC_ROLE_ART[role];
  return (
    <RoleDisc rim={classicRimOf(role)} size={size} className={className} label={showLabel ? CLASSIC_ROLE_DICTIONARY[role].nameZh : undefined}>
      <Art />
    </RoleDisc>
  );
}
