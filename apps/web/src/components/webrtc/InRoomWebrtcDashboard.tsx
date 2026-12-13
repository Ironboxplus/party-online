// 房内实时监控台（懒加载分包）：由语音诊断弹出层「打开实时监控台」展开的全高侧滑抽屉。
// Esc / 关闭按钮即可收起，不打断对局；语音会话与游戏舞台保持原样。
import * as Dialog from '@radix-ui/react-dialog';
import { Activity, X } from 'lucide-react';
import { motion } from 'motion/react';
import type { LiveKitVoice } from '../../voice/useLiveKitVoice';
import { RoomTelemetryPanel } from './RoomTelemetryPanel';
import type { DashboardMember } from './types';

export interface InRoomWebrtcDashboardProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly voice: LiveKitVoice;
  readonly members: readonly DashboardMember[];
  readonly selfId: string | null;
}

export function InRoomWebrtcDashboard({ open, onOpenChange, voice, members, selfId }: InRoomWebrtcDashboardProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/45 backdrop-blur-[2px]" />
        <Dialog.Content
          data-testid="inroom-webrtc-dashboard"
          aria-describedby={undefined}
          className="fixed inset-y-0 right-0 z-[71] flex w-full max-w-[980px] flex-col bg-base-950 text-ivory-100 shadow-[var(--shadow-float)] outline-none sm:border-l sm:border-ivory-200/10"
        >
          <motion.div
            initial={{ x: 32, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 320, damping: 32 }}
            className="flex min-h-0 flex-1 flex-col"
          >
            <header className="flex h-[52px] shrink-0 items-center gap-2 border-b border-ivory-200/10 px-3 md:px-5">
              <Activity className="size-4 text-[#8fd3ec]" />
              <Dialog.Title className="min-w-0 flex-1 truncate text-[15px] font-bold text-ivory-50">实时连接监控台</Dialog.Title>
              <span className="hidden text-[12px] text-ivory-200/50 sm:inline">每秒刷新 · 最近六十秒</span>
              <Dialog.Close asChild>
                <button type="button" aria-label="关闭监控台" className="grid size-9 place-items-center rounded-lg text-ivory-200/70 ring-1 ring-ivory-200/12 transition hover:text-ivory-50">
                  <X className="size-4" />
                </button>
              </Dialog.Close>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-3 md:p-5">
              <RoomTelemetryPanel voice={voice} members={members} selfId={selfId} />
            </div>
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
