// 移植自定稿原型 components/RoleToken.tsx：圆形身份纹章（角色与阵营取自 @online/shared）。
// 圆形身份纹章。阵营双重编码（颜色 + 外环纹样，色弱时仍可辨认）：
// - 狼人阵营 = 朱红外环 + 内向獠牙刻痕；
// - 好人阵营 = 月蓝外环 + 点状内环；
// - 皮匠独立阵营 = 皮革棕外环 + 缝线刻痕；
// - 神职（经典狼人杀）= 金色双环 + 四芒星点。
// 各角色靠轮廓区分：狼头 / 爪印 / 提灯 / 眼 / 礼帽面罩 / 小丑帽 / 歪葫芦 / 闹钟弯月 / 针线兽皮 / 弓箭 / 小屋。
import { useId, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { ROLE_DICTIONARY, type RoleId, type Team } from "@online/shared";
import { cn } from "../../lib/utils";

export const INK = "#262a33";
export const WOLF = "#c4553a";
export const MOON = "#5b7fc0";
export const GOLD = "#b8903f";
export const IVORY = "#f6f4ef";
export const LEATHER = "#a8743f";
export const GODLY = "#c9a04e";

export const TEAM_COLOR: Record<Team, string> = { WEREWOLF: WOLF, VILLAGE: MOON, TANNER: LEATHER };

/** 圆形纹章外环纹样。 */
export type RimKind = "wolf" | "village" | "tanner" | "god";

const RIM_OF_TEAM: Record<Team, RimKind> = { WEREWOLF: "wolf", VILLAGE: "village", TANNER: "tanner" };
const RIM_COLOR: Record<RimKind, string> = { wolf: WOLF, village: MOON, tanner: LEATHER, god: GODLY };

/** 一夜终极狼人杀 11 个角色的中文简称（席位小标、身份池密排时使用）。 */
export const ROLE_SHORT_ZH: Record<RoleId, string> = {
  WEREWOLF: "狼",
  MINION: "爪",
  MASON: "守",
  SEER: "预",
  ROBBER: "盗",
  TROUBLEMAKER: "捣",
  DRUNK: "酒",
  INSOMNIAC: "失",
  TANNER: "皮",
  HUNTER: "猎",
  VILLAGER: "民",
};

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

/** 爪牙：墨色兽爪印 + 金色爪尖，掌心一枚朱红忠诚之眼。 */
function Minion() {
  return (
    <g>
      <path d="M15.2 20.6 L13.2 15.2 L18.2 18.8 Z M25 11.8 L25.4 6 L28.6 10.9 Z M39 11.8 L38.6 6 L35.4 10.9 Z M48.8 20.6 L50.8 15.2 L45.8 18.8 Z" fill={GOLD} />
      <ellipse cx={17.4} cy={27} rx={4.6} ry={6} transform="rotate(-25 17.4 27)" fill={INK} />
      <ellipse cx={26.2} cy={18.6} rx={4.8} ry={6.4} transform="rotate(-8 26.2 18.6)" fill={INK} />
      <ellipse cx={37.8} cy={18.6} rx={4.8} ry={6.4} transform="rotate(8 37.8 18.6)" fill={INK} />
      <ellipse cx={46.6} cy={27} rx={4.6} ry={6} transform="rotate(25 46.6 27)" fill={INK} />
      <path
        d="M32 30.5 C24 30.5 18 37 18 43.5 C18 49 22.5 52.4 27 51.2 C29.5 50.5 30.5 49.2 32 49.2 C33.5 49.2 34.5 50.5 37 51.2 C41.5 52.4 46 49 46 43.5 C46 37 40 30.5 32 30.5 Z"
        fill={INK}
      />
      <path d="M25.4 41.6 Q32 36.6 38.6 41.6 Q32 46.6 25.4 41.6 Z" fill={WOLF} />
      <circle cx={32} cy={41.6} r={2} fill={IVORY} />
    </g>
  );
}

/** 守夜人：提灯守夜，灯焰金色，两侧光芒表示同伴互认。 */
function Mason() {
  return (
    <g>
      <circle cx={32} cy={7.4} r={3} fill="none" stroke={INK} strokeWidth={2} />
      <path d="M21.5 13.5 H42.5 L39.4 18 H24.6 Z" fill={INK} />
      <rect x={23.5} y={17.6} width={17} height={25.4} rx={3} fill={IVORY} stroke={INK} strokeWidth={2.4} />
      <path d="M28.2 18 V43 M35.8 18 V43" stroke={MOON} strokeWidth={1.2} opacity={0.55} />
      <path d="M32 22.5 C35.6 27 36.6 30.6 32 36.6 C27.4 30.6 28.4 27 32 22.5 Z" fill={GOLD} />
      <path d="M32 27.6 C33.5 29.6 33.7 31.4 32 33.8 C30.3 31.4 30.5 29.6 32 27.6 Z" fill="#fff4d6" />
      <path d="M20.5 42.6 H43.5 L40.8 48 H23.2 Z" fill={INK} />
      <path d="M12.5 25.5 L17.5 27.6 M12 32 H17 M12.5 38.5 L17.5 36.4 M51.5 25.5 L46.5 27.6 M52 32 H47 M51.5 38.5 L46.5 36.4" stroke={GOLD} strokeWidth={2} strokeLinecap="round" />
      <path d="M19 55 Q32 60.5 45 55" fill="none" stroke={MOON} strokeWidth={2.2} strokeLinecap="round" />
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

/** 酒鬼：歪倒的金色酒葫芦，腰系月蓝绳结，瓶口洒出酒滴与气泡。 */
function Drunk() {
  return (
    <g>
      <g transform="rotate(26 32 34)">
        <rect x={29.4} y={7.6} width={5.2} height={5.4} rx={1.2} fill={INK} />
        <circle cx={32} cy={19.6} r={7.4} fill={GOLD} stroke={INK} strokeWidth={2.2} />
        <circle cx={32} cy={39.2} r={12.6} fill={GOLD} stroke={INK} strokeWidth={2.4} />
        <rect x={28.6} y={24.2} width={6.8} height={5} fill={GOLD} />
        <path d="M26.6 27.4 Q32 30.8 37.4 27.4" stroke={MOON} strokeWidth={2.8} fill="none" strokeLinecap="round" />
        <path d="M24.8 37.6 Q26.6 32.4 31.6 32" stroke="#fff4d6" strokeWidth={2} fill="none" strokeLinecap="round" opacity={0.85} />
      </g>
      <path d="M49 21 C49 24.8 46 26 44.8 23.4 C44.2 21.8 46.8 19 49 15.6 Z" fill={MOON} />
      <circle cx={52.6} cy={31.4} r={2.4} fill="none" stroke={MOON} strokeWidth={1.4} />
      <circle cx={55.4} cy={38.6} r={1.5} fill={MOON} />
      <path d="M12 52 Q20 56 28 52" fill="none" stroke={INK} strokeWidth={2} strokeLinecap="round" opacity={0.6} />
    </g>
  );
}

/** 失眠者：双耳闹钟 + 左上弯月，指针停在深夜。 */
function Insomniac() {
  return (
    <g>
      <path d="M12.6 11.4 a7.6 7.6 0 1 0 9.2 9.6 a5.8 5.8 0 0 1 -9.2 -9.6 z" fill={GOLD} />
      <path d="M21.6 21 Q22.4 14.6 28.6 14.2" stroke={INK} strokeWidth={3.2} fill="none" strokeLinecap="round" />
      <path d="M46.4 21 Q45.6 14.6 39.4 14.2" stroke={INK} strokeWidth={3.2} fill="none" strokeLinecap="round" />
      <circle cx={34} cy={35.5} r={17.4} fill={IVORY} stroke={INK} strokeWidth={2.6} />
      {Array.from({ length: 12 }, (_, i) => (
        <line key={i} x1={34} y1={20.4} x2={34} y2={i % 3 === 0 ? 24 : 22.4} stroke={INK} strokeWidth={i % 3 === 0 ? 1.8 : 1.1} transform={`rotate(${i * 30} 34 35.5)`} />
      ))}
      <path d="M34 35.5 L34 25.6" stroke={INK} strokeWidth={2.4} strokeLinecap="round" />
      <path d="M34 35.5 L41.2 39.6" stroke={MOON} strokeWidth={2.8} strokeLinecap="round" />
      <circle cx={34} cy={35.5} r={2.3} fill={GOLD} stroke={INK} strokeWidth={1} />
      <path d="M23 51 L20.2 55.6 M45 51 L47.8 55.6" stroke={INK} strokeWidth={2.6} strokeLinecap="round" />
    </g>
  );
}

/** 皮匠：缝线兽皮 + 斜穿钢针与金线（独立阵营的手艺人）。 */
function Tanner() {
  return (
    <g>
      <path
        d="M20 14 C24 16.4 27 12.4 32 13.4 C37 12.4 40 16.4 44 14 C47.4 17.8 50.2 19.2 51.2 24 C48.4 28.4 50.4 34 49.4 40 C50.4 46 46.4 50.2 42.4 51.2 C38.4 49.4 35.2 53.2 32 52.2 C28.8 53.2 25.6 49.4 21.6 51.2 C17.6 50.2 13.6 46 14.6 40 C13.6 34 15.6 28.4 12.8 24 C13.8 19.2 16.6 17.8 20 14 Z"
        fill="#c49261"
        stroke={INK}
        strokeWidth={2.2}
        strokeLinejoin="round"
      />
      <path d="M20 20.6 C25.6 22.6 38.4 22.6 44 20.6 M19.4 45.2 C25.6 43.2 38.4 43.2 44.6 45.2" fill="none" stroke={IVORY} strokeWidth={1.6} strokeDasharray="2.4 2.4" />
      <path d="M17 49 L46.6 18.4" stroke={INK} strokeWidth={2.8} strokeLinecap="round" />
      <ellipse cx={45} cy={20} rx={1.1} ry={2.5} transform="rotate(44 45 20)" fill={IVORY} />
      <path d="M45.8 19.4 C52.4 14.4 55 26.4 48.6 30.2 C43.8 33 42 38 46.6 42.4" fill="none" stroke={GOLD} strokeWidth={2.2} strokeLinecap="round" />
    </g>
  );
}

/** 猎人：满弦长弓搭一支月蓝尾羽的箭。 */
function Hunter() {
  return (
    <g>
      <path d="M18 9.6 C34 16 38 48 18 54.4" fill="none" stroke={INK} strokeWidth={3.8} strokeLinecap="round" />
      <path d="M18 9.6 L18 54.4" stroke={GOLD} strokeWidth={1.4} />
      <path d="M10.5 32 H50" stroke={INK} strokeWidth={2.4} strokeLinecap="round" />
      <path d="M57 32 L48 26.8 L50 32 L48 37.2 Z" fill={INK} />
      <path d="M10.6 32 L6.4 27 M10.6 32 L6.4 37 M15 32 L10.8 27 M15 32 L10.8 37" stroke={MOON} strokeWidth={2.2} strokeLinecap="round" />
      <rect x={29.4} y={28.2} width={4.4} height={7.6} rx={1.2} fill={GOLD} stroke={INK} strokeWidth={1} />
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

/** 角色图形（64×64 画布，不含底盘），经典狼人杀复用其中的狼人 / 预言家 / 猎人 / 村民。 */
export const ROLE_ART: Record<RoleId, () => ReactElement> = {
  WEREWOLF: Werewolf,
  MINION: Minion,
  MASON: Mason,
  SEER: Seer,
  ROBBER: Robber,
  TROUBLEMAKER: Troublemaker,
  DRUNK: Drunk,
  INSOMNIAC: Insomniac,
  TANNER: Tanner,
  HUNTER: Hunter,
  VILLAGER: Villager,
};

/** 不带底盘的角色图形，用于阶段轨与小胶囊。 */
export function RoleGlyph({ role, size = 24, className }: { role: RoleId; size?: number; className?: string }) {
  const Art = ROLE_ART[role];
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cn("shrink-0", className)} aria-hidden>
      <Art />
    </svg>
  );
}

function Rim({ rim }: { rim: RimKind }) {
  const color = RIM_COLOR[rim];
  switch (rim) {
    case "wolf":
      return (
        <>
          {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
            <path key={a} d="M29.6 2.6 L34.4 2.6 L32 7.4 Z" fill={color} transform={`rotate(${a + 22.5} 32 32)`} />
          ))}
        </>
      );
    case "village":
      return <circle cx={32} cy={32} r={27} fill="none" stroke={color} strokeWidth={0.9} strokeDasharray="1.4 2.6" opacity={0.8} />;
    case "tanner":
      return (
        <>
          {Array.from({ length: 20 }, (_, i) => (
            <line key={i} x1={32} y1={3.6} x2={32} y2={7.2} stroke={color} strokeWidth={1.3} strokeLinecap="round" transform={`rotate(${i * 18 + 9} 32 32)`} />
          ))}
        </>
      );
    case "god":
      return (
        <>
          <circle cx={32} cy={32} r={27.4} fill="none" stroke={color} strokeWidth={0.9} opacity={0.85} />
          {[0, 90, 180, 270].map((a) => (
            <path key={a} d="M32 2.8 L33.4 5.6 L32 8.4 L30.6 5.6 Z" fill={color} transform={`rotate(${a + 45} 32 32)`} />
          ))}
        </>
      );
  }
}

// ------------------------------------------------------------------ 中文名签

/** 纹章直径小于该值时不叠名签（超小缩略章放不下，改由旁边的文字说明）。 */
export const ROLE_TAG_MIN_SIZE = 34;

/** 名签字号随纹章直径收放：9–13px。 */
export function roleTagFont(size: number): number {
  return Math.max(9, Math.min(13, Math.round(size * 0.2)));
}

/**
 * 在给定宽度内放下一行名签文字的字号（汉字按 1 个字号宽估算，两侧各留约半个字号的内边距）。
 * 放不下时收到 min 为止，再放不下由名签自身截断。
 */
export function tagFontFor(text: string, maxWidth: number, max = 11, min = 9): number {
  const chars = [...text.replace(/\s/g, "")].length;
  return Math.max(min, Math.min(max, Math.floor(maxWidth / (chars + 1.2))));
}

/** 纹章名签：暗底细金框的中文名药丸（「变动」时整圈金框更亮）。 */
export function RoleNameTag({
  children,
  fontPx,
  changed,
  className,
  style,
  anchor,
}: {
  children: ReactNode;
  fontPx: number;
  changed?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 圆台测量锚点（弧线小标据此避让）。 */
  anchor?: string;
}) {
  return (
    <span
      data-anchor={anchor}
      className={cn(
        "pointer-events-none flex items-center justify-center gap-0.5 overflow-hidden whitespace-nowrap rounded-full bg-base-950/95 font-bold leading-none tracking-wide text-ivory-50 shadow-[0_2px_6px_rgba(0,0,0,0.55)] ring-1",
        changed ? "ring-gold" : "ring-gold/55",
        className,
      )}
      style={{ fontSize: fontPx, height: Math.round(fontPx * 1.6), paddingInline: Math.round(fontPx * 0.55), ...style }}
    >
      {children}
    </span>
  );
}

/**
 * 圆形纹章底盘：月石圆盘 + 外环纹样，children 为 64×64 画布上的角色图形。
 * 给出 label 且直径不小于 ROLE_TAG_MIN_SIZE 时，在圆盘底边叠一枚中文名签；此时外层固定为 size 像素见方。
 */
export function RoleDisc({ rim, size = 48, className, label, children }: { rim: RimKind; size?: number; className?: string; label?: string; children: ReactNode }) {
  const id = useId().replace(/:/g, "");
  const ring = RIM_COLOR[rim];
  const tagged = Boolean(label) && size >= ROLE_TAG_MIN_SIZE;
  const disc = (
    <svg viewBox="0 0 64 64" width={size} height={size} className={tagged ? "block size-full" : cn("shrink-0", className)} aria-hidden>
      <defs>
        <radialGradient id={`d${id}`} cx="0.38" cy="0.32" r="0.75">
          <stop offset="0" stopColor="#fbf9f4" />
          <stop offset="0.7" stopColor="#e8e2d4" />
          <stop offset="1" stopColor="#d3cbb8" />
        </radialGradient>
      </defs>
      <circle cx={32} cy={32} r={30.5} fill={`url(#d${id})`} stroke={ring} strokeWidth={3} />
      <Rim rim={rim} />
      <g transform="translate(9.6 9.6) scale(0.7)">{children}</g>
    </svg>
  );
  if (!tagged) return disc;
  return (
    <span className={cn("relative inline-block shrink-0 align-middle", className)} style={{ width: size, height: size }}>
      {disc}
      <RoleNameTag fontPx={roleTagFont(size)} className="absolute bottom-0 left-1/2 -translate-x-1/2 translate-y-[30%]">
        {label}
      </RoleNameTag>
    </span>
  );
}

/** 圆形身份纹章：月石圆盘 + 阵营外环 + 角色图形；showLabel 时在底边叠中文名签（label 可覆盖默认名称）。 */
export function RoleToken({ role, size = 48, className, showLabel, label }: { role: RoleId; size?: number; className?: string; showLabel?: boolean; label?: string }) {
  const Art = ROLE_ART[role];
  return (
    <RoleDisc rim={RIM_OF_TEAM[ROLE_DICTIONARY[role].team]} size={size} className={className} label={showLabel ? (label ?? ROLE_DICTIONARY[role].nameZh) : undefined}>
      <Art />
    </RoleDisc>
  );
}
