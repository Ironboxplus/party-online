// 席位边缘的通用语音 / 就绪印记（移植自定稿原型 components/Marks.tsx），三款游戏的圆形席位共用。
import { AnimatePresence, motion } from "motion/react";
import { Check, Lock, MicOff, Moon } from "lucide-react";
import { cn } from "../lib/utils";
import { Tip } from "./Tip";

export interface SeatVoice {
  speaking: boolean;
  selfMuted: boolean;
  nightLock: boolean;
}

/** 麦克风状态：夜晚全员禁言（深紫月牙锁）与自己闭麦（灰色斜杠麦）形状、颜色都不同。 */
export function MicBadge({ voice, className }: { voice: SeatVoice; className?: string }) {
  if (voice.nightLock) {
    return (
      <Tip text="夜晚全员禁言">
        <span aria-label="夜晚全员禁言" className={cn("grid size-[24px] place-items-center rounded-full bg-nightlock ring-[2.5px] ring-base-950", className)}>
          <span className="relative">
            <Moon className="size-[12px] fill-ivory-100 text-ivory-100" />
            <Lock className="absolute -bottom-1 -right-1.5 size-[9px] text-ivory-50" strokeWidth={3} />
          </span>
        </span>
      </Tip>
    );
  }
  if (voice.selfMuted) {
    return (
      <Tip text="已闭麦">
        <span aria-label="已闭麦" className={cn("grid size-[24px] place-items-center rounded-full bg-[#59616a] ring-[2.5px] ring-base-950", className)}>
          <MicOff className="size-[12px] text-ivory-100" strokeWidth={2.5} />
        </span>
      </Tip>
    );
  }
  return null;
}

/** Discord 式说话环：常亮翠绿外圈 + 两道向外扩散的声波。 */
export function SpeakRing({ on }: { on: boolean }) {
  return (
    <AnimatePresence>
      {on && (
        <motion.span key="ring" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="pointer-events-none absolute inset-0">
          {[0, 1].map((i) => (
            <motion.span
              key={i}
              className="absolute inset-0 rounded-full border-2 border-speak"
              animate={{ scale: [1, 1.32], opacity: [0.7, 0] }}
              transition={{ duration: 1.6, repeat: Infinity, delay: i * 0.8, ease: "easeOut" }}
            />
          ))}
          <span className="absolute -inset-[5px] rounded-full border-[3px] border-speak shadow-[0_0_18px_rgba(61,220,151,0.55)]" />
        </motion.span>
      )}
    </AnimatePresence>
  );
}

/** 准备期席位环上的就绪勾印。 */
export function ReadyMark({ ready, className }: { ready: boolean; className?: string }) {
  return ready ? (
    <Tip text="已就绪">
      <motion.span
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        aria-label="已就绪"
        className={cn("grid size-[24px] place-items-center rounded-full bg-speak text-base-950 ring-[2.5px] ring-base-950", className)}
      >
        <Check className="size-3.5" strokeWidth={3.5} />
      </motion.span>
    </Tip>
  ) : null;
}

