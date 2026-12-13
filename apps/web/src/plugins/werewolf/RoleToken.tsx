// 移植自定稿原型 components/RoleToken.tsx：圆形身份纹章（角色与阵营取自 @online/shared）。
// 圆形身份纹章。阵营双重编码：狼人阵营=朱红外环 + 内向獠牙刻痕；好人阵营=月蓝外环 + 点状内环。
// 各角色靠轮廓区分（狼头 / 眼 / 礼帽面罩 / 小丑帽 / 小屋），色弱时仍可辨认。
import { useId, type ReactElement } from "react";
import { ROLE_DICTIONARY, type RoleId, type Team } from "@online/shared";
import { cn } from "../../lib/utils";

export const INK = "#262a33";
export const WOLF = "#c4553a";
export const MOON = "#5b7fc0";
export const GOLD = "#b8903f";
export const IVORY = "#f6f4ef";

export const TEAM_COLOR: Record<Team, string> = { WEREWOLF: WOLF, VILLAGE: MOON };

function Werewolf() {
  return (
    <g>
      <path d="M45.5 6.5 a8.5 8.5 0 1 0 9.5 12.5 a6.8 6.8 0 0 1 -9.5 -12.5 z" fill={GOLD} />
      <path
        d="M32 51 C28.5 51 25.5 48.5 23.5 45.5 L19.5 40.5 L21 39.5 L17.5 35 C15.8 31.5 15.2 27.5 16 23.5 L17 11.5 L25 18.8 C27.3 18.2 29.6 17.8 32 17.8 C34.4 17.8 36.7 18.2 39 18.8 L47 11.5 L48 23.5 C48.8 27.5 48.2 31.5 46.5 35 L43 39.5 L44.5 40.5 L40.5 45.5 C38.5 48.5 35.5 51 32 51 Z"
        fill={INK}
      />
      <path d="M19 15.5 L23.8 20 L19.6 22.8 Z" fill={WOLF} />
      <path d="M45 15.5 L40.2 20 L44.4 22.8 Z" fill={WOLF} />
      <path d="M22.8 28.6 L29.2 31 L24.2 32.6 Z" fill={GOLD} />
      <path d="M41.2 28.6 L34.8 31 L39.8 32.6 Z" fill={GOLD} />
      <path d="M32 33 L27.6 41.5 L32 46.5 L36.4 41.5 Z" fill="#4a4351" />
      <path d="M29.6 41.4 H34.4 L32 44.2 Z" fill={IVORY} />
    </g>
  );
}

function Seer() {
  return (
    <g>
      <path d="M32 5.5 L33.6 10.4 L38.5 12 L33.6 13.6 L32 18.5 L30.4 13.6 L25.5 12 L30.4 10.4 Z" fill={GOLD} />
      <circle cx={21} cy={15} r={1.4} fill={GOLD} />
      <circle cx={43} cy={15} r={1.4} fill={GOLD} />
      <path d="M9.5 35 Q32 14 54.5 35 Q32 56 9.5 35 Z" fill={IVORY} stroke={INK} strokeWidth={2.6} strokeLinejoin="round" />
      <circle cx={32} cy={35} r={9.2} fill={MOON} />
      <circle cx={32} cy={35} r={4.2} fill={INK} />
      <circle cx={34.8} cy={32} r={1.7} fill="#ffffff" />
      <path d="M14 46 L10.5 50 M22 50.5 L20.5 55 M42 50.5 L43.5 55 M50 46 L53.5 50" stroke={INK} strokeWidth={2} strokeLinecap="round" />
    </g>
  );
}

function Robber() {
  return (
    <g>
      <path d="M20 24.5 C20 11.5 44 11.5 44 24.5 Z" fill={INK} />
      <rect x={20} y={19.5} width={24} height={3.4} fill={MOON} />
      <rect x={13.5} y={23.2} width={37} height={4} rx={2} fill={INK} />
      <path
        d="M9.5 34 C14 29 24 29 32 33 C40 29 50 29 54.5 34 C56 41 50.5 46 43.5 45 C38.5 44.4 35 41.8 32 39.2 C29 41.8 25.5 44.4 20.5 45 C13.5 46 8 41 9.5 34 Z"
        fill={INK}
      />
      <ellipse cx={21.2} cy={37} rx={5.2} ry={3.2} fill={IVORY} />
      <ellipse cx={42.8} cy={37} rx={5.2} ry={3.2} fill={IVORY} />
      <path d="M9.5 34 L4.5 31 M9.8 36.5 L4.5 39.5" stroke={INK} strokeWidth={2} strokeLinecap="round" />
      <circle cx={32} cy={53} r={5.4} fill={GOLD} stroke={INK} strokeWidth={1.4} />
      <circle cx={32} cy={53} r={2.6} fill="none" stroke={INK} strokeWidth={1.1} />
    </g>
  );
}

function Troublemaker() {
  return (
    <g>
      <path d="M18.5 42 C14.5 34 11 26.5 9 18.5 C17 22 23 30 27 40.5 Z" fill={INK} />
      <path d="M26.5 40.5 C27.2 30.5 29.2 20.5 32 10.5 C34.8 20.5 36.8 30.5 37.5 40.5 Z" fill={MOON} stroke={INK} strokeWidth={1.4} strokeLinejoin="round" />
      <path d="M37 40.5 C41 30 47 22 55 18.5 C53 26.5 49.5 34 45.5 42 Z" fill={INK} />
      <circle cx={9} cy={18.5} r={3.3} fill={GOLD} stroke={INK} strokeWidth={1.2} />
      <circle cx={32} cy={10} r={3.3} fill={GOLD} stroke={INK} strokeWidth={1.2} />
      <circle cx={55} cy={18.5} r={3.3} fill={GOLD} stroke={INK} strokeWidth={1.2} />
      <path d="M16 41 Q32 46.5 48 41 L46.5 47.5 Q32 52.5 17.5 47.5 Z" fill={INK} />
      <path d="M24 45.6 l2 -2 l2 2 l-2 2 z M30 46.6 l2 -2 l2 2 l-2 2 z M36 45.6 l2 -2 l2 2 l-2 2 z" fill={GOLD} />
      <path d="M21 56 Q32 60.5 43 56" fill="none" stroke={MOON} strokeWidth={2.2} strokeLinecap="round" />
      <path d="M19.5 53.2 L21 56.6 L17.6 57.4 Z M44.5 53.2 L43 56.6 L46.4 57.4 Z" fill={MOON} />
    </g>
  );
}

function Villager() {
  return (
    <g>
      <rect x={40} y={16} width={5} height={10} fill={INK} />
      <path d="M11 33 L32 14 L53 33 Z" fill={INK} strokeLinejoin="round" />
      <rect x={17} y={31} width={30} height={20} fill={IVORY} stroke={INK} strokeWidth={2.4} />
      <path d="M28 51 V42 a4 4 0 0 1 8 0 V51 Z" fill={MOON} />
      <rect x={20.5} y={35} width={5.5} height={5.5} fill={GOLD} stroke={INK} strokeWidth={1.2} />
      <path d="M9 52.5 H55" stroke={INK} strokeWidth={2.2} strokeLinecap="round" />
      <path d="M50 52 V42 M50 44 l-3 -3 M50 46.5 l3 -3 M50 49 l-3 -3" stroke={GOLD} strokeWidth={1.6} strokeLinecap="round" />
    </g>
  );
}

const ART: Record<RoleId, () => ReactElement> = {
  WEREWOLF: Werewolf,
  SEER: Seer,
  ROBBER: Robber,
  TROUBLEMAKER: Troublemaker,
  VILLAGER: Villager,
};

/** 不带底盘的角色图形，用于阶段轨与小胶囊。 */
export function RoleGlyph({ role, size = 24, className }: { role: RoleId; size?: number; className?: string }) {
  const Art = ART[role];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cn("shrink-0", className)} aria-hidden>
      <Art />
    </svg>
  );
}

/** 圆形身份纹章：月石圆盘 + 阵营外环 + 角色图形。 */
export function RoleToken({ role, size = 48, className }: { role: RoleId; size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  const team = ROLE_DICTIONARY[role].team;
  const ring = TEAM_COLOR[team];
  const Art = ART[role];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cn("shrink-0", className)} aria-hidden>
      <defs>
        <radialGradient id={`d${id}`} cx="0.38" cy="0.32" r="0.75">
          <stop offset="0" stopColor="#fbf9f4" />
          <stop offset="0.7" stopColor="#e8e2d4" />
          <stop offset="1" stopColor="#d3cbb8" />
        </radialGradient>
      </defs>
      <circle cx={32} cy={32} r={30.5} fill={`url(#d${id})`} stroke={ring} strokeWidth={3} />
      {team === "WEREWOLF" ? (
        [0, 45, 90, 135, 180, 225, 270, 315].map((a) => <path key={a} d="M29.6 2.6 L34.4 2.6 L32 7.4 Z" fill={ring} transform={`rotate(${a + 22.5} 32 32)`} />)
      ) : (
        <circle cx={32} cy={32} r={27} fill="none" stroke={ring} strokeWidth={0.9} strokeDasharray="1.4 2.6" opacity={0.8} />
      )}
      <g transform="translate(9.6 9.6) scale(0.7)">
        <Art />
      </g>
    </svg>
  );
}
