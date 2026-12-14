// 阿瓦隆 8 个角色的圆形纹章：复用狼人杀 RoleDisc 月石底盘与阵营外环（蓝方 = 月蓝点状环，红方 = 朱红獠牙环），
// 各角色靠轮廓区分：梅林星辰法球 / 派西维尔圣杯 / 忠臣长剑圆盾 / 刺客匕首弯月 / 莫甘娜魔镜面纱 /
// 莫德雷德暗影王冠 / 奥伯伦孤星面具 / 爪牙兜帽身影。全部为 64×64 画布上的矢量图形。
import type { AvalonRoleId } from '@online/shared';
import type { ReactElement } from 'react';
import { cn } from '../../lib/utils';
import { GOLD, INK, IVORY, MOON, RoleDisc, WOLF } from '../werewolf/RoleToken';
import { roleCamp, roleShortName } from './view-model';

const VIOLET = '#6d5a9e';
const NIGHT = '#3a3f4c';

/** 梅林：托座上的星辰法球，球心四芒星，头顶弯月。 */
function Merlin() {
  return (
    <g>
      <path d="M40.5 5.5 a7 7 0 1 0 6.5 9.8 a5.6 5.6 0 0 1 -6.5 -9.8 z" fill={GOLD} />
      <circle cx={32} cy={29} r={14} fill={MOON} />
      <circle cx={32} cy={29} r={14} fill="none" stroke={INK} strokeWidth={1.6} />
      <path d="M26.5 21.5 a9 9 0 0 1 8 -3.2" fill="none" stroke={IVORY} strokeWidth={2.2} strokeLinecap="round" opacity={0.8} />
      <path d="M32 21.5 L34 27 L39.5 29 L34 31 L32 36.5 L30 31 L24.5 29 L30 27 Z" fill={IVORY} />
      <path d="M21 44 H43 L46.5 52 H17.5 Z" fill={INK} />
      <path d="M24.5 41.5 H39.5 L41 44.5 H23 Z" fill={GOLD} />
      <circle cx={17} cy={16} r={1.4} fill={GOLD} />
      <circle cx={50} cy={27} r={1.2} fill={GOLD} />
    </g>
  );
}

/** 派西维尔：金色圣杯，杯口两缕光（感应两位人影）。 */
function Percival() {
  return (
    <g>
      <path d="M22.5 6.5 L25.5 14" stroke={GOLD} strokeWidth={2} strokeLinecap="round" />
      <path d="M41.5 6.5 L38.5 14" stroke={GOLD} strokeWidth={2} strokeLinecap="round" />
      <path d="M18 17 H46 C46 28.5 40.5 35.5 32 35.5 C23.5 35.5 18 28.5 18 17 Z" fill={GOLD} />
      <path d="M18 17 H46" stroke={INK} strokeWidth={2} strokeLinecap="round" />
      <path d="M23 21 C23.5 26.5 26.5 30.5 30 31.5" fill="none" stroke={IVORY} strokeWidth={1.8} strokeLinecap="round" opacity={0.85} />
      <path d="M29.5 35 H34.5 V44 H29.5 Z" fill={INK} />
      <path d="M22 51.5 C22 47 26.5 44 32 44 C37.5 44 42 47 42 51.5 Z" fill={INK} />
      <circle cx={32} cy={25} r={2.6} fill={MOON} />
    </g>
  );
}

/** 亚瑟忠臣：直立长剑压在圆盾之上。 */
function LoyalServant() {
  return (
    <g>
      <circle cx={32} cy={36} r={15} fill={MOON} />
      <circle cx={32} cy={36} r={15} fill="none" stroke={GOLD} strokeWidth={2.4} />
      <circle cx={32} cy={36} r={9} fill="none" stroke={IVORY} strokeWidth={1.2} opacity={0.6} />
      <path d="M32 4.5 L35 9.5 V40 H29 V9.5 Z" fill={IVORY} stroke={INK} strokeWidth={1.4} strokeLinejoin="round" />
      <path d="M22.5 40 H41.5 V44 H22.5 Z" fill={GOLD} stroke={INK} strokeWidth={1.2} />
      <path d="M30 44 H34 V53 H30 Z" fill={INK} />
      <circle cx={32} cy={55} r={2.6} fill={GOLD} />
    </g>
  );
}

/** 刺客：斜持匕首，刃尖滴血，背后一弯残月。 */
function Assassin() {
  return (
    <g>
      <path d="M20 9 a13 13 0 1 0 15 18.5 a10.5 10.5 0 0 1 -15 -18.5 z" fill={NIGHT} />
      <path d="M47.5 10.5 L50.5 13.5 L27.5 39 L24.5 36 Z" fill={IVORY} stroke={INK} strokeWidth={1.4} strokeLinejoin="round" />
      <path d="M20.5 34 L29.5 43 L27 45.5 L18 36.5 Z" fill={GOLD} stroke={INK} strokeWidth={1.2} />
      <path d="M23.5 42 L17 48.5 L19.5 51 L26 44.5 Z" fill={INK} />
      <circle cx={16.5} cy={51} r={2.4} fill={WOLF} />
      <path d="M47 18 C47 21 45 22.5 45 24.5 a2 2 0 0 0 4 0 C49 22.5 47 21 47 18 Z" fill={WOLF} />
    </g>
  );
}

/** 莫甘娜：手持魔镜，镜面映出假的星辰，面纱垂落。 */
function Morgana() {
  return (
    <g>
      <path d="M12 14 C18 8 26 8 30 12 C24 14 18 20 16 28 C13 24 11 19 12 14 Z" fill={VIOLET} opacity={0.85} />
      <ellipse cx={34} cy={25} rx={12.5} ry={15} fill={INK} />
      <ellipse cx={34} cy={25} rx={9.5} ry={12} fill={VIOLET} />
      <ellipse cx={34} cy={25} rx={12.5} ry={15} fill="none" stroke={WOLF} strokeWidth={2} />
      <path d="M34 18 L35.5 23.5 L41 25 L35.5 26.5 L34 32 L32.5 26.5 L27 25 L32.5 23.5 Z" fill={IVORY} opacity={0.9} />
      <path d="M31.5 39.5 H36.5 L35.5 54 H32.5 Z" fill={INK} />
      <circle cx={34} cy={55} r={2.4} fill={GOLD} />
    </g>
  );
}

/** 莫德雷德：暗影中的黑色王冠，镶朱红宝石。 */
function Mordred() {
  return (
    <g>
      <ellipse cx={32} cy={47} rx={18} ry={4.5} fill={NIGHT} opacity={0.55} />
      <path d="M13.5 22 L22 31 L27 15 L32 28 L37 15 L42 31 L50.5 22 L46.5 43 H17.5 Z" fill={INK} stroke={GOLD} strokeWidth={1.6} strokeLinejoin="round" />
      <path d="M18 38 H46" stroke={GOLD} strokeWidth={1.4} />
      <circle cx={27} cy={15} r={2.6} fill={WOLF} />
      <circle cx={37} cy={15} r={2.6} fill={WOLF} />
      <circle cx={13.5} cy={22} r={2.2} fill={GOLD} />
      <circle cx={50.5} cy={22} r={2.2} fill={GOLD} />
      <path d="M32 30.5 L35 34.5 L32 38.5 L29 34.5 Z" fill={WOLF} />
    </g>
  );
}

/** 奥伯伦：只有一只眼孔的半面具，身旁一颗孤星。 */
function Oberon() {
  return (
    <g>
      <path d="M48 9.5 L49.6 13.6 L54 15 L49.6 16.4 L48 20.5 L46.4 16.4 L42 15 L46.4 13.6 Z" fill={GOLD} />
      <path
        d="M14 24 C14 19 21 16 32 16 C43 16 50 19 50 24 C50 33 44 42 36 46 C33.5 47.3 30.5 47.3 28 46 C20 42 14 33 14 24 Z"
        fill={INK}
      />
      <path d="M21 26.5 C23 23.5 27.5 23.5 29.5 26.5 C27.5 29.5 23 29.5 21 26.5 Z" fill={WOLF} />
      <path d="M35 26.5 C37 24 41 24 43 26.5" fill="none" stroke={NIGHT} strokeWidth={2.2} strokeLinecap="round" />
      <path d="M26 37 C29 39 35 39 38 37" fill="none" stroke={NIGHT} strokeWidth={1.8} strokeLinecap="round" />
      <path d="M32 16 V46" stroke={GOLD} strokeWidth={1} opacity={0.6} />
    </g>
  );
}

/** 莫德雷德爪牙：兜帽身影，阴影里两点朱红眼光。 */
function Minion() {
  return (
    <g>
      <path d="M32 6 C21 6 14.5 15 14.5 27 C14.5 34 16 40 13 52 H51 C48 40 49.5 34 49.5 27 C49.5 15 43 6 32 6 Z" fill={INK} />
      <path d="M32 14 C25 14 21.5 20 21.5 27.5 C21.5 33 25.5 37.5 32 37.5 C38.5 37.5 42.5 33 42.5 27.5 C42.5 20 39 14 32 14 Z" fill={NIGHT} />
      <circle cx={27.5} cy={27} r={2.3} fill={WOLF} />
      <circle cx={36.5} cy={27} r={2.3} fill={WOLF} />
      <path d="M24 52 L32 43 L40 52" fill="none" stroke={GOLD} strokeWidth={1.6} strokeLinejoin="round" />
    </g>
  );
}

export const AVALON_ROLE_ART: Record<AvalonRoleId, () => ReactElement> = {
  MERLIN: Merlin,
  PERCIVAL: Percival,
  LOYAL_SERVANT: LoyalServant,
  ASSASSIN: Assassin,
  MORGANA: Morgana,
  MORDRED: Mordred,
  OBERON: Oberon,
  MINION: Minion,
};

/** 圆形身份纹章：月石底盘 + 阵营外环 + 角色图形；showLabel 时在底边叠中文名签（长名用简称）。 */
export function AvalonRoleToken({ role, size = 48, className, showLabel }: { role: AvalonRoleId; size?: number; className?: string; showLabel?: boolean }) {
  const Art = AVALON_ROLE_ART[role];
  return (
    <RoleDisc rim={roleCamp(role) === 'evil' ? 'wolf' : 'village'} size={size} className={className} label={showLabel ? roleShortName(role) : undefined}>
      <Art />
    </RoleDisc>
  );
}

/** 不带底盘的角色图形（小胶囊、投票矩阵里使用）。 */
export function AvalonRoleGlyph({ role, size = 24, className }: { role: AvalonRoleId; size?: number; className?: string }) {
  const Art = AVALON_ROLE_ART[role];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cn('shrink-0', className)} aria-hidden>
      <Art />
    </svg>
  );
}
