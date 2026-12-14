// 移植自定稿原型 components/SealNode.tsx。
// 中央席：星盘上的圆形石板凹槽，代表开局时未发给任何玩家的身份。未查验=哑光深空封印纹（刻度环 + 八芒星刻痕）；
// 可查验时封印环呼吸发光；查验 / 结算时原地揭开光晕露出圆形身份纹章。下方标「中央席 N」与「未发身份」或揭开后的中文名签，
// 点下方标签弹出「中央席是什么」的说明（标签按钮与封印按钮是兄弟节点，不嵌套）。
import { motion } from "motion/react";
import { useId } from "react";
import type { CenterSeatId, RoleId } from "@online/shared";
import { InfoPopover } from "../../components/InfoPopover";
import { CENTER_HINT, CENTER_LABEL, CENTER_SUBTITLE, type RoleCaption, type Sticker } from "./view-model";
import { InitialBadge, MemoryMark, RoleCaptionTag } from "./Marks";
import { RoleToken } from "./RoleToken";
import { RevealHalo, onRim, type NodeTarget } from "./SeatNode";

export interface SealNodeProps {
  slot: CenterSeatId;
  role: RoleId | null;
  glowKey?: number;
  target: NodeTarget;
  selectedIndex?: number;
  sticker?: Sticker | null;
  initial?: { role: RoleId; changed: boolean } | null;
  /** 揭开时代替「未发身份」副标题的中文名签。 */
  caption?: RoleCaption | null;
  /** 圆盘直径（像素）。 */
  diameter: number;
  dim?: boolean;
  highlight?: boolean;
  ariaLabel: string;
  onClick?: () => void;
  onHover?: (on: boolean) => void;
}

export function SealNode(p: SealNodeProps) {
  const interactive = Boolean(p.onClick);
  const d = p.diameter;
  const markSize = Math.round(Math.max(20, Math.min(28, d * 0.4)));
  return (
    <motion.div animate={{ opacity: p.dim ? 0.35 : 1 }} className="relative flex flex-col items-center gap-1" onPointerEnter={() => p.onHover?.(true)} onPointerLeave={() => p.onHover?.(false)}>
      <div className="relative" style={{ width: d, height: d }}>
        {p.target === "legal" && <span className="pointer-events-none absolute -inset-[7px] animate-breathe rounded-full border-2 border-gold shadow-[0_0_20px_4px_rgba(208,173,102,0.4)]" />}
        {p.target === "selected" && <span className="pointer-events-none absolute -inset-[7px] rounded-full border-[2.5px] border-amber bg-amber/10 shadow-[0_0_24px_6px_rgba(226,167,62,0.5)]" />}
        {p.highlight && <span className="pointer-events-none absolute -inset-[5px] rounded-full border-2 border-ivory-50/80 shadow-[0_0_20px_2px_rgba(246,244,239,0.35)]" />}
        <motion.button
          type="button"
          data-anchor={`node-${p.slot}`}
          data-testid={`seal-${p.slot}`}
          aria-label={p.ariaLabel}
          disabled={!interactive}
          onClick={p.onClick}
          whileHover={interactive ? { scale: 1.06 } : undefined}
          whileTap={interactive ? { scale: 0.95 } : undefined}
          className="relative block size-full rounded-full bg-[#0a0d18] p-[3px] shadow-[inset_0_3px_8px_rgba(0,0,0,0.8),0_1px_0_rgba(255,255,255,0.06),var(--shadow-node)] ring-1 ring-[#8a93c8]/25"
        >
          {p.role ? (
            <motion.span
              key={`${p.role}-${p.glowKey ?? 0}`}
              initial={p.glowKey ? { scale: 0.4, opacity: 0, filter: "brightness(2.4)" } : false}
              animate={{ scale: 1, opacity: 1, filter: "brightness(1)" }}
              transition={{ type: "spring", stiffness: 200, damping: 16 }}
              className="block size-full"
            >
              <RoleToken role={p.role} size={d} className="size-full" />
            </motion.span>
          ) : (
            <SealFace />
          )}
        </motion.button>
        {p.role && p.glowKey !== undefined && <RevealHalo key={p.glowKey} />}
        {p.sticker && (
          <span className="absolute z-20" style={onRim(-45)}>
            <MemoryMark sticker={p.sticker} size={markSize} className="relative" />
          </span>
        )}
        {p.initial && (
          <span className="absolute z-20" style={onRim(-135)}>
            <InitialBadge role={p.initial.role} changed={p.initial.changed} size={markSize - 2} className="relative" />
          </span>
        )}
        {p.selectedIndex !== undefined && (
          <span className="absolute z-20 grid size-6 place-items-center rounded-full bg-amber text-[12px] font-bold text-ink shadow-md" style={onRim(-45)}>
            {p.selectedIndex}
          </span>
        )}
      </div>
      {/* 中央席名是封印按钮的兄弟节点：点开看「中央席是什么」，不影响点封印本身 */}
      <InfoPopover title={CENTER_LABEL[p.slot]} tag={CENTER_SUBTITLE} body={CENTER_HINT}>
        <button
          type="button"
          data-anchor={`cap-${p.slot}`}
          aria-label={`${CENTER_LABEL[p.slot]}：点击查看说明`}
          className="flex flex-col items-center gap-0.5 whitespace-nowrap rounded-md leading-none"
        >
          <span className="text-[11px] font-medium tracking-wider text-ivory-200/75">{CENTER_LABEL[p.slot]}</span>
          {p.caption ? (
            <RoleCaptionTag caption={p.caption} maxWidth={Math.round(d * 1.25)} />
          ) : (
            <span className="text-[9px] tracking-wider text-ivory-200/45 md:text-[10px]">{CENTER_SUBTITLE}</span>
          )}
        </button>
      </InfoPopover>
    </motion.div>
  );
}

/** 哑光深空封印纹：外圈刻度环 + 八芒星几何刻痕 + 圆心月点。 */
function SealFace() {
  const id = useId().replace(/:/g, "");
  const star = Array.from({ length: 16 }, (_, i) => {
    const r = i % 2 === 0 ? 19 : 8.5;
    const a = (i * Math.PI) / 8 - Math.PI / 2;
    return `${32 + r * Math.cos(a)},${32 + r * Math.sin(a)}`;
  }).join(" ");
  return (
    <svg viewBox="0 0 64 64" className="size-full" aria-hidden>
      <defs>
        <radialGradient id={`s${id}`} cx="0.4" cy="0.35" r="0.8">
          <stop offset="0" stopColor="#262d48" />
          <stop offset="1" stopColor="#121628" />
        </radialGradient>
      </defs>
      <circle cx={32} cy={32} r={31} fill={`url(#s${id})`} />
      {Array.from({ length: 36 }, (_, i) => (
        <line
          key={i}
          x1={32}
          y1={2.5}
          x2={32}
          y2={i % 3 === 0 ? 6.5 : 4.5}
          stroke="#c8b27a"
          strokeOpacity={i % 3 === 0 ? 0.55 : 0.28}
          strokeWidth={0.8}
          transform={`rotate(${i * 10} 32 32)`}
        />
      ))}
      <circle cx={32} cy={32} r={24} fill="none" stroke="#c8b27a" strokeOpacity={0.2} strokeWidth={0.7} />
      <polygon points={star} fill="rgba(200,178,122,0.06)" stroke="#c8b27a" strokeOpacity={0.45} strokeWidth={0.9} strokeLinejoin="round" />
      <circle cx={32} cy={32} r={3.2} fill="#c8b27a" fillOpacity={0.65} />
    </svg>
  );
}
