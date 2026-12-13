// 复制自定稿原型 components/GameArt.tsx。大厅游戏入口的主视觉：每款游戏一枚圆形纹章 + 各自的环形底纹，全部矢量绘制。
import { useId, type ReactNode } from "react";
import { ClassicRoleToken } from "../plugins/classic-werewolf/ClassicRoleToken";
import { RoleToken } from "../plugins/werewolf/RoleToken";

const ringPath = (cx: number, cy: number, r: number) => `M ${cx - r} ${cy} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`;

/** 固定伪随机，避免每次渲染星点跳动。 */
const rand = (i: number, n: number) => {
  const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453;
  return x - Math.floor(x);
};

/** 一夜狼人杀：月夜星盘圆环 + 狼 / 眼 / 面具三枚圆形纹章。 */
export function WerewolfArt() {
  const id = useId().replace(/:/g, "");
  return (
    <div className="relative size-full overflow-hidden" style={{ background: "radial-gradient(circle at 50% 55%, #26306a 0%, #141a3a 45%, #0b0f22 100%)" }}>
      <svg viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden>
        <defs>
          <radialGradient id={`m${id}`} cx="0.4" cy="0.4" r="0.7">
            <stop offset="0" stopColor="#fff4d6" />
            <stop offset="1" stopColor="#d9b66a" />
          </radialGradient>
        </defs>
        {Array.from({ length: 46 }, (_, i) => (
          <circle key={i} cx={rand(i, 1) * 320} cy={rand(i, 2) * 200} r={0.4 + rand(i, 3)} fill="#e3e7ff" opacity={0.2 + rand(i, 4) * 0.5} />
        ))}
        {[34, 58, 82, 112].map((r, i) => (
          <path key={r} d={ringPath(160, 108, r)} fill="none" stroke="#a9b2ee" strokeOpacity={0.3 - i * 0.05} strokeWidth={i === 2 ? 1.2 : 0.8} strokeDasharray={i === 1 ? "1 5" : undefined} />
        ))}
        {Array.from({ length: 48 }, (_, i) => {
          const a = (i * 7.5 * Math.PI) / 180;
          const r1 = i % 4 === 0 ? 88 : 85;
          return <line key={i} x1={160 + 82 * Math.cos(a)} y1={108 + 82 * Math.sin(a)} x2={160 + r1 * Math.cos(a)} y2={108 + r1 * Math.sin(a)} stroke="#a9b2ee" strokeOpacity={0.35} strokeWidth={0.8} />;
        })}
        <path d="M 236 26 a 16 16 0 1 0 18 24 a 12.5 12.5 0 0 1 -18 -24 z" fill={`url(#m${id})`} />
        <path d={`M ${160 + 82 * Math.cos(-2.6)} ${108 + 82 * Math.sin(-2.6)} A 82 82 0 0 1 ${160 + 82 * Math.cos(-1.9)} ${108 + 82 * Math.sin(-1.9)}`} fill="none" stroke="#d0ad66" strokeWidth={2} strokeLinecap="round" opacity={0.8} />
      </svg>
      <div className="absolute left-1/2 top-[54%] -translate-x-1/2 -translate-y-1/2 drop-shadow-[0_10px_18px_rgba(0,0,0,0.55)]">
        <RoleToken role="WEREWOLF" size={74} className="md:size-[86px]" />
      </div>
      <div className="absolute left-[calc(50%-74px)] top-[64%] -translate-x-1/2 -translate-y-1/2 md:left-[calc(50%-92px)]">
        <RoleToken role="SEER" size={40} className="md:size-[46px]" />
      </div>
      <div className="absolute left-[calc(50%+74px)] top-[64%] -translate-x-1/2 -translate-y-1/2 md:left-[calc(50%+92px)]">
        <RoleToken role="ROBBER" size={40} className="md:size-[46px]" />
      </div>
    </div>
  );
}

/** 经典多夜狼人杀：血月古堡星盘（十二刻度对应最多十二席）+ 女巫 / 守卫 / 猎人三枚圆形纹章。 */
export function ClassicWerewolfArt() {
  const id = useId().replace(/:/g, "");
  return (
    <div className="relative size-full overflow-hidden" style={{ background: "radial-gradient(circle at 50% 45%, #4a1a22 0%, #26101a 48%, #0e070c 100%)" }}>
      <svg viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden>
        <defs>
          <radialGradient id={`b${id}`} cx="0.38" cy="0.36" r="0.75">
            <stop offset="0" stopColor="#ffb08f" />
            <stop offset="0.55" stopColor="#d2482f" />
            <stop offset="1" stopColor="#7d1a17" />
          </radialGradient>
        </defs>
        {Array.from({ length: 38 }, (_, i) => (
          <circle key={i} cx={rand(i, 5) * 320} cy={rand(i, 6) * 130} r={0.4 + rand(i, 7) * 0.9} fill="#ffe3dc" opacity={0.15 + rand(i, 8) * 0.45} />
        ))}
        <circle cx={250} cy={42} r={30} fill="#c4553a" opacity={0.14} />
        <circle cx={250} cy={42} r={17} fill={`url(#b${id})`} />
        {[36, 60, 84, 110].map((r, i) => (
          <path key={r} d={ringPath(160, 104, r)} fill="none" stroke="#e8a596" strokeOpacity={0.3 - i * 0.05} strokeWidth={i === 2 ? 1.2 : 0.8} strokeDasharray={i === 1 ? "1 5" : undefined} />
        ))}
        {Array.from({ length: 12 }, (_, i) => {
          const a = ((i * 30 - 90) * Math.PI) / 180;
          const r1 = i % 3 === 0 ? 93 : 89;
          return <line key={i} x1={160 + 84 * Math.cos(a)} y1={104 + 84 * Math.sin(a)} x2={160 + r1 * Math.cos(a)} y2={104 + r1 * Math.sin(a)} stroke="#e8a596" strokeOpacity={0.55} strokeWidth={1.1} />;
        })}
        <path d={`M ${160 + 84 * Math.cos(-0.5)} ${104 + 84 * Math.sin(-0.5)} A 84 84 0 0 1 ${160 + 84 * Math.cos(0.15)} ${104 + 84 * Math.sin(0.15)}`} fill="none" stroke="#d0ad66" strokeWidth={2} strokeLinecap="round" opacity={0.8} />
        <path
          d="M0 200 V168 H30 V140 H34 V136 H38 V140 H42 V136 H46 V140 H52 V165 H100 V130 L109 112 L118 130 V174 H202 V126 L212 106 L222 126 V162 H262 V142 H266 V138 H270 V142 H274 V138 H278 V142 H284 V168 H320 V200 Z"
          fill="#0b0508"
          opacity={0.94}
        />
        <rect x={107} y={140} width={4} height={7} rx={1} fill="#e0703f" opacity={0.85} />
        <rect x={210} y={136} width={4} height={7} rx={1} fill="#e0703f" opacity={0.85} />
        <rect x={38} y={150} width={3} height={5} rx={1} fill="#e0703f" opacity={0.6} />
      </svg>
      <div className="absolute left-1/2 top-[50%] -translate-x-1/2 -translate-y-1/2 drop-shadow-[0_10px_18px_rgba(0,0,0,0.6)]">
        <ClassicRoleToken role="WITCH" size={74} className="md:size-[86px]" />
      </div>
      <div className="absolute left-[calc(50%-74px)] top-[62%] -translate-x-1/2 -translate-y-1/2 md:left-[calc(50%-92px)]">
        <ClassicRoleToken role="GUARD" size={40} className="md:size-[46px]" />
      </div>
      <div className="absolute left-[calc(50%+74px)] top-[62%] -translate-x-1/2 -translate-y-1/2 md:left-[calc(50%+92px)]">
        <ClassicRoleToken role="HUNTER" size={40} className="md:size-[46px]" />
      </div>
    </div>
  );
}

/** 谁是间谍：雷达坐标环（十字准线 + 扫描扇区）+ 密探放大镜纹章。 */
export function SpyArt() {
  const id = useId().replace(/:/g, "");
  const blips = [
    [104, 72],
    [226, 140],
    [212, 64],
  ];
  return (
    <div className="relative size-full overflow-hidden" style={{ background: "radial-gradient(circle at 50% 55%, #1f4a4c 0%, #12292d 50%, #0a1416 100%)" }}>
      <svg viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden>
        <defs>
          <linearGradient id={`w${id}`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#6fe0c8" stopOpacity={0} />
            <stop offset="1" stopColor="#6fe0c8" stopOpacity={0.32} />
          </linearGradient>
        </defs>
        {[30, 54, 78, 104].map((r, i) => (
          <path key={r} d={ringPath(160, 108, r)} fill="none" stroke="#8fe3d2" strokeOpacity={0.32 - i * 0.05} strokeWidth={0.9} />
        ))}
        <line x1={40} y1={108} x2={280} y2={108} stroke="#8fe3d2" strokeOpacity={0.22} strokeWidth={0.8} />
        <line x1={160} y1={0} x2={160} y2={200} stroke="#8fe3d2" strokeOpacity={0.22} strokeWidth={0.8} />
        {Array.from({ length: 24 }, (_, i) => {
          const a = (i * 15 * Math.PI) / 180;
          return <line key={i} x1={160 + 78 * Math.cos(a)} y1={108 + 78 * Math.sin(a)} x2={160 + 84 * Math.cos(a)} y2={108 + 84 * Math.sin(a)} stroke="#8fe3d2" strokeOpacity={0.4} strokeWidth={0.8} />;
        })}
        <path d={`M 160 108 L ${160 + 104 * Math.cos(-0.9)} ${108 + 104 * Math.sin(-0.9)} A 104 104 0 0 1 ${160 + 104} 108 Z`} fill={`url(#w${id})`} />
        {blips.map(([x, y], i) => (
          <g key={i}>
            <circle cx={x} cy={y} r={7} fill="none" stroke="#6fe0c8" strokeOpacity={0.35} />
            <circle cx={x} cy={y} r={2.6} fill={i === 1 ? "#f0a35e" : "#6fe0c8"} />
          </g>
        ))}
      </svg>
      <Crest className="top-[54%]" ring="#6fe0c8">
        <svg viewBox="0 0 64 64" className="size-full" aria-hidden>
          <circle cx={27} cy={27} r={14} fill="#dff5ef" stroke="#1d3436" strokeWidth={4} />
          <circle cx={27} cy={27} r={6} fill="#2f7f74" />
          <circle cx={27} cy={27} r={2.6} fill="#13201f" />
          <circle cx={29.5} cy={24.5} r={1.3} fill="#fff" />
          <path d="M37.5 37.5 L50 50" stroke="#1d3436" strokeWidth={7} strokeLinecap="round" />
          <path d="M38.5 38.5 L49 49" stroke="#b98a4a" strokeWidth={3.5} strokeLinecap="round" />
        </svg>
      </Crest>
    </div>
  );
}

/** 你画我猜：画笔轨线 + 色彩调色环纹章。 */
export function DrawArt() {
  const colors = ["#e8604c", "#f0a35e", "#f2d06b", "#7fcf7a", "#4fb6c9", "#5b7fc0", "#9a7fd1", "#d77fb4"];
  return (
    <div className="relative size-full overflow-hidden" style={{ background: "radial-gradient(circle at 50% 55%, #3a3140 0%, #231f29 50%, #141217 100%)" }}>
      <svg viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 size-full" aria-hidden>
        <path d="M 20 150 C 70 90, 110 170, 150 120 S 230 40, 300 80" fill="none" stroke="#f0a35e" strokeWidth={5} strokeLinecap="round" opacity={0.55} />
        <path d="M 30 60 C 80 30, 120 80, 170 50 S 250 30, 300 150" fill="none" stroke="#4fb6c9" strokeWidth={3.5} strokeLinecap="round" opacity={0.45} />
        <path d="M 40 185 C 100 160, 170 190, 220 170 S 280 140, 310 175" fill="none" stroke="#d77fb4" strokeWidth={3} strokeLinecap="round" opacity={0.4} strokeDasharray="1 7" />
        {[46, 70].map((r, i) => (
          <path key={r} d={ringPath(160, 108, r)} fill="none" stroke="#efe3cf" strokeOpacity={0.18 - i * 0.05} strokeWidth={0.9} />
        ))}
      </svg>
      <div className="absolute left-1/2 top-[54%] size-[86px] -translate-x-1/2 -translate-y-1/2 md:size-[100px]">
        <svg viewBox="0 0 100 100" className="size-full drop-shadow-[0_10px_18px_rgba(0,0,0,0.55)]" aria-hidden>
          {colors.map((c, i) => {
            const a0 = (i * 45 - 90 - 20) * (Math.PI / 180);
            const a1 = (i * 45 - 90 + 20) * (Math.PI / 180);
            return <path key={c} d={`M ${50 + 47 * Math.cos(a0)} ${50 + 47 * Math.sin(a0)} A 47 47 0 0 1 ${50 + 47 * Math.cos(a1)} ${50 + 47 * Math.sin(a1)}`} stroke={c} strokeWidth={7} fill="none" strokeLinecap="round" />;
          })}
          <circle cx={50} cy={50} r={36} fill="#f3ede2" stroke="#2a2430" strokeWidth={2} />
          <path d="M 34 68 L 61 33" stroke="#2a2430" strokeWidth={7} strokeLinecap="round" />
          <path d="M 61 33 L 67 26" stroke="#b98a4a" strokeWidth={7} strokeLinecap="round" />
          <path d="M 31 72 C 27 76, 26 72, 24 77" stroke="#e8604c" strokeWidth={4} strokeLinecap="round" fill="none" />
          <circle cx={36} cy={66} r={4.5} fill="#e8604c" />
        </svg>
      </div>
    </div>
  );
}

function Crest({ children, className, ring }: { children: ReactNode; className?: string; ring: string }) {
  return (
    <div
      className={`absolute left-1/2 grid size-[78px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full p-2 drop-shadow-[0_10px_18px_rgba(0,0,0,0.55)] md:size-[90px] ${className ?? ""}`}
      style={{ background: "radial-gradient(circle at 38% 32%, #fbf9f4, #e3ddcf 70%, #cfc6b2)", boxShadow: `0 0 0 3px ${ring}, inset 0 0 0 6px rgba(0,0,0,0.04)` }}
    >
      {children}
    </div>
  );
}
