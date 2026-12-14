// 移植自定稿原型 components/Marks.tsx。
// 附着在圆形席位 / 封印边缘的小印记：麦克风状态、观测印记、初始身份章、锁票蜡封、出局印章、票数标尺。
import { motion } from "motion/react";
import { ArrowLeftRight, ArrowRight, Lock, Skull, TriangleAlert, Trophy, Vote, X } from "lucide-react";
import type { RoleId } from "@online/shared";
import type { ReactNode } from "react";
import { Tip } from "../../components/Tip";
import { cn } from "../../lib/utils";
import { RoleNameTag, RoleToken, tagFontFor } from "./RoleToken";

import { captionText, roleName, type RoleCaption, type SeatInfo, type Sticker } from "./view-model";

/**
 * 席位 / 中央席下方常驻的中文名签：变动时「初始 → 现在」用金色箭头与金字突出，结算时未变写「（未变）」。
 * 放在圆盘外（不压住边缘的麦克风 / 印记角标），字号按可用宽度在 9–11px 间收放。
 */
export function RoleCaptionTag({ caption, maxWidth, anchor }: { caption: RoleCaption; maxWidth: number; anchor?: string }) {
  const font = tagFontFor(captionText(caption), maxWidth);
  const icon = Math.round(font * 1.05);
  return (
    <RoleNameTag fontPx={font} changed={caption.kind === "changed"} anchor={anchor} style={{ maxWidth }}>
      {caption.kind === "changed" ? (
        <>
          <span className="text-ivory-200/80">{roleName(caption.from)}</span>
          <ArrowRight className="shrink-0 text-gold" style={{ width: icon, height: icon }} strokeWidth={3} />
          <span className="text-gold">{caption.to ? roleName(caption.to) : "？"}</span>
        </>
      ) : caption.kind === "kept" ? (
        <>
          {roleName(caption.role)}
          <span className="font-medium text-ivory-200/55">（未变）</span>
        </>
      ) : (
        roleName(caption.role)
      )}
    </RoleNameTag>
  );
}

/** 只有本人可见的观测印记：琥珀虚线圆环，表示"当时看到的"，不是席位现状。 */
export function MemoryMark({ sticker, size = 30, className }: { sticker: Sticker; size?: number; className?: string }) {
  return (
    <Tip text={sticker.tip}>
      <motion.span
        aria-label={sticker.tip}
        initial={{ scale: 0.3, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 260, damping: 16, delay: 0.2 }}
        className={cn("absolute z-20 grid place-items-center rounded-full border-[1.5px] border-dashed border-amber bg-base-900/95 shadow-lg", className)}
        style={{ width: size, height: size }}
      >
        {sticker.role ? (
          <RoleToken role={sticker.role} size={size - 7} />
        ) : (
          <ArrowLeftRight className="text-amber" style={{ width: size * 0.48, height: size * 0.48 }} strokeWidth={2.6} />
        )}
        {sticker.role && sticker.icon === "swap" && (
          <span className="absolute -left-1 -top-1 grid size-[14px] place-items-center rounded-full bg-amber text-base-950">
            <ArrowLeftRight className="size-[9px]" strokeWidth={3} />
          </span>
        )}
        {sticker.mayChange && (
          <span className="absolute -bottom-1 -right-1 grid size-[15px] place-items-center rounded-full bg-base-950 ring-1 ring-warn/70">
            <TriangleAlert className="size-[10px] text-warn" strokeWidth={2.6} />
          </span>
        )}
      </motion.span>
    </Tip>
  );
}

/** 结算时左上角的初始身份小圆章；发生过变动的带金环和调换标记。 */
export function InitialBadge({ role, changed, size = 28, className }: { role: RoleId; changed: boolean; size?: number; className?: string }) {
  return (
    <Tip text={`初始身份：${roleName(role)}${changed ? "（已被调换）" : ""}`}>
      <span
        className={cn("absolute z-20 grid place-items-center rounded-full bg-base-950 ring-2", changed ? "ring-gold" : "ring-ivory-200/25", className)}
        style={{ width: size, height: size }}
      >
        <RoleToken role={role} size={size - 4} />
        {changed && (
          <span className="absolute -bottom-1 -right-1 grid size-[13px] place-items-center rounded-full bg-gold text-ink">
            <ArrowLeftRight className="size-[9px]" strokeWidth={3} />
          </span>
        )}
      </span>
    </Tip>
  );
}

/** 名字胶囊：带座位号；maxWidth 由圆台排布给出，长昵称截断，不越出舞台。 */
export function NamePill({ seat, maxWidth, children }: { seat: SeatInfo; maxWidth?: number; children?: ReactNode }) {
  const m = seat;
  const me = seat.isMe;
  return (
    <span
      data-anchor={`pill-${seat.seatId}`}
      title={m.name}
      className="flex h-[24px] min-w-0 items-center gap-1 whitespace-nowrap rounded-full bg-base-950/75 pl-1 pr-1.5 text-[12px] font-medium text-ivory-100 ring-1 ring-ivory-200/10 md:text-[13px]"
      style={maxWidth ? { maxWidth } : undefined}
    >
      <span className="tabular grid size-4 shrink-0 place-items-center rounded-full font-mono text-[10px] font-bold text-base-950" style={{ background: m.color }}>
        {m.seatNo}
      </span>
      <span className="min-w-0 truncate">{m.name}</span>
      {me && (
        <span className="shrink-0 rounded-full px-1 text-[10px] font-bold text-base-950" style={{ background: m.color }}>
          你
        </span>
      )}
      {children}
    </span>
  );
}

/** 白天"准备投票"小标。 */
export function VoteChip() {
  return (
    <Tip text="准备投票">
      <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} aria-label="准备投票" className="grid size-[18px] place-items-center rounded-full bg-gold text-base-950 shadow">
        <Vote className="size-3" strokeWidth={2.5} />
      </motion.span>
    </Tip>
  );
}

/** 红金蜡封锁章（只表示已锁票，不透露投给谁）。 */
export function WaxSeal({ className }: { className?: string }) {
  return (
    <Tip text="已锁票">
      <motion.span
        aria-label="已锁票"
        initial={{ scale: 2.2, opacity: 0, rotate: -30 }}
        animate={{ scale: 1, opacity: 1, rotate: -8 }}
        transition={{ type: "spring", stiffness: 380, damping: 18 }}
        className={cn("relative grid size-[30px] place-items-center", className)}
      >
        <svg viewBox="0 0 32 32" className="absolute inset-0 drop-shadow-[0_3px_3px_rgba(0,0,0,0.5)]" aria-hidden>
          <path
            d="M16 1.5 C19 3 20.5 1.8 23 3.6 C25.6 5.4 25 7.6 27.4 9.6 C29.8 11.8 30.6 13.4 30 16.4 C29.4 19.4 30.8 21 28.6 23.8 C26.4 26.6 24.4 25.8 21.8 28.2 C19.2 30.6 17 30.2 14 30.4 C11 30.6 9.8 28.8 7.2 27.2 C4.6 25.6 3.4 24 2.4 21 C1.4 18 2.4 16 2 13 C1.6 10 3.4 8.4 5.4 6.2 C7.4 4 9.6 4.2 12 2.6 C13.6 1.6 14.6 0.8 16 1.5 Z"
            fill="#8e2f22"
          />
          <circle cx={16} cy={16} r={9.5} fill="none" stroke="#d0ad66" strokeWidth={1.3} />
        </svg>
        <Lock className="relative size-3 text-[#f3dcb0]" strokeWidth={2.8} />
      </motion.span>
    </Tip>
  );
}

/**
 * 结算票数标尺：每个实心点是一位投票人的身份色；至少显示 2 格，第 2 格前的红线表示出局门槛
 * （得票最高且至少 2 票者出局，并列最高同时出局）。
 */
export function VotePips({ voters }: { voters: string[] }) {
  const slots = Math.max(2, voters.length);
  return (
    <Tip text={`得票 ${voters.length}，得票最高且至少 2 票者出局`}>
      <span className="flex items-center gap-[3px] rounded-full bg-base-950/75 px-1.5 py-1 ring-1 ring-ivory-200/10">
        {Array.from({ length: slots }, (_, i) => (
          <span key={i} className="flex items-center gap-[3px]">
            {i === 1 && <span className="h-3 w-[2px] rounded bg-bad" />}
            <span
              className={cn("size-[9px] rounded-full", !voters[i] && "border border-ivory-200/25")}
              style={voters[i] ? { background: voters[i] } : undefined}
            />
          </span>
        ))}
      </span>
    </Tip>
  );
}

export function OutcomeMark({ win }: { win: boolean }) {
  return (
    <Tip text={win ? "胜" : "负"}>
      <span aria-label={win ? "胜" : "负"} className={cn("grid size-[18px] place-items-center rounded-full", win ? "bg-gold text-base-950" : "bg-[#4b545d] text-ivory-200")}>
        {win ? <Trophy className="size-3" strokeWidth={2.5} /> : <X className="size-3" strokeWidth={3} />}
      </span>
    </Tip>
  );
}

/** 红色出局印章，斜压在圆形席位右侧。 */
export function DeadStamp({ className }: { className?: string }) {
  return (
    <motion.span
      initial={{ scale: 2.4, opacity: 0, rotate: 8 }}
      animate={{ scale: 1, opacity: 1, rotate: -14 }}
      transition={{ type: "spring", stiffness: 300, damping: 16, delay: 0.9 }}
      className={cn(
        "pointer-events-none absolute z-30 flex items-center gap-0.5 whitespace-nowrap rounded-md border-2 border-bad bg-base-950/90 px-1 py-0.5 text-[11px] font-black tracking-[0.15em] text-bad shadow-lg md:gap-1 md:border-[2.5px] md:px-1.5 md:text-[13px]",
        className,
      )}
    >
      <Skull className="size-3 md:size-3.5" strokeWidth={2.6} />
      出局
    </motion.span>
  );
}
