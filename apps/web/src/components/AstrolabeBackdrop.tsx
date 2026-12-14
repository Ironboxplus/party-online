// 观象台星盘背景（一夜议事台、经典狼人杀与阿瓦隆圆台共用，移自定稿原型 CouncilStage 的 Backdrop）：
// 夜晚星点 + 同心刻度环 + 穿过所有席位中心的金色议事圆台细环；
// 叠一层环境微粒让舞台「活起来」：夜晚幽蓝星尘、血月暗红余烬、白天淡金光斑（减少动态偏好下静止）。
import { motion } from 'motion/react';
import type { RingFrame } from '../lib/geometry';
import { AmbientParticles } from './StageEffects';

/** 固定的伪随机星点，避免每次渲染跳动。 */
const STARS = Array.from({ length: 90 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(1), y: r(2), s: 0.4 + r(3) * 1.1, o: 0.15 + r(4) * 0.5 };
});

export interface AstrolabeBackdropProps {
  night: boolean;
  w: number;
  h: number;
  /** 星盘圆心（通常是台心）。 */
  cx: number;
  cy: number;
  /** 议事圆台（席位所在椭圆），不给则不画。 */
  frame?: RingFrame | null;
  /** 血月色调（经典狼人杀夜晚）。 */
  bloodMoon?: boolean;
}

export function AstrolabeBackdrop({ night, w, h, cx, cy, frame, bloodMoon }: AstrolabeBackdropProps) {
  if (w <= 0 || h <= 0) return null;
  const base = Math.min(w, h);
  const line = night ? (bloodMoon ? '#d79a8a' : '#9aa3dc') : '#e9cfb2';
  const rings = [0.22, 0.36, 0.52, 0.7, 0.9, 1.15];
  return (
    <>
      <AmbientParticles mode={night ? (bloodMoon ? 'blood' : 'night') : 'day'} />
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
        <motion.g initial={false} animate={{ opacity: night ? 1 : 0 }} transition={{ duration: 0.8 }}>
          {STARS.map((s, i) => (
            <circle key={i} cx={s.x * w} cy={s.y * h} r={s.s} fill="#dfe4ff" opacity={s.o} />
          ))}
        </motion.g>
        <circle
          cx={cx}
          cy={cy}
          r={base * 0.22}
          fill={night ? (bloodMoon ? 'rgba(196,85,58,0.07)' : 'rgba(120,132,210,0.06)') : 'rgba(240,220,200,0.05)'}
          stroke={line}
          strokeOpacity={0.22}
          strokeWidth={1}
        />
        {rings.map((k, i) => (
          <circle
            key={k}
            cx={cx}
            cy={cy}
            r={base * k}
            fill="none"
            stroke={line}
            strokeOpacity={0.13 - i * 0.015}
            strokeWidth={i === 2 ? 1.2 : 0.8}
            strokeDasharray={i === 1 ? '1 7' : i === 3 ? '60 14 4 14' : undefined}
          />
        ))}
        {frame && (
          <ellipse cx={frame.cx} cy={frame.cy} rx={frame.rx} ry={frame.ry} fill="none" stroke="#d0ad66" strokeOpacity={0.22} strokeWidth={1.2} strokeDasharray="2 5" />
        )}
        {Array.from({ length: 72 }, (_, i) => {
          const a = (i * 5 * Math.PI) / 180;
          const r0 = base * 0.52;
          const r1 = r0 + (i % 6 === 0 ? 9 : 4);
          return (
            <line
              key={i}
              x1={cx + r0 * Math.cos(a)}
              y1={cy + r0 * Math.sin(a)}
              x2={cx + r1 * Math.cos(a)}
              y2={cy + r1 * Math.sin(a)}
              stroke={line}
              strokeOpacity={i % 6 === 0 ? 0.24 : 0.12}
              strokeWidth={0.8}
            />
          );
        })}
      </svg>
    </>
  );
}
