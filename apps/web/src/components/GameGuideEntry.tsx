// 玩法教程入口（留在首屏分包的轻量部分）：
// - GuideSheetHost：首次打开时才懒加载教程抽屉分包，之后保持挂载以保留关闭动画；
// - GuideIntroStrip：每款游戏首次进房时在顶栏下方显示一条速览（文档流内，不覆盖任何操作按钮）。
import type { PlayableGameId } from '@online/shared';
import { BookOpen, Check } from 'lucide-react';
import { Suspense, lazy, useState } from 'react';
import { guideOf, type GuideTabId } from '../lib/game-guides';
import { useGuideIntro } from '../lib/guide-progress';

const GameGuideSheet = lazy(() => import('./GameGuideSheet').then((m) => ({ default: m.GameGuideSheet })));

export function GuideSheetHost({
  gameId,
  open,
  onOpenChange,
  initialTab,
}: {
  gameId: PlayableGameId | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialTab?: GuideTabId;
}) {
  const [mounted, setMounted] = useState(false);
  if (open && !mounted) setMounted(true);
  if (!mounted || gameId === null) return null;
  return (
    <Suspense fallback={null}>
      <GameGuideSheet open={open} onOpenChange={onOpenChange} gameId={gameId} initialTab={initialTab} />
    </Suspense>
  );
}

export function GuideIntroStrip({ gameId, onOpenGuide }: { gameId: PlayableGameId; onOpenGuide: () => void }) {
  const { show, dismiss } = useGuideIntro(gameId);
  const guide = guideOf(gameId);
  if (!show || !guide) return null;
  return (
    <div
      data-testid="guide-intro-strip"
      data-game-id={gameId}
      className="relative z-20 flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-gold/20 bg-gradient-to-r from-[#2a2416]/95 via-base-900/95 to-base-900/95 px-3 py-2 md:px-5"
    >
      <div className="flex min-w-0 flex-[1_1_240px] items-start gap-2">
        <BookOpen className="mt-0.5 size-4 shrink-0 text-gold" />
        <p className="min-w-0 text-[12px] leading-snug text-ivory-100/90">
          <span className="font-bold text-gold">初次玩{guide.title}？</span>
          {guide.intro}
        </p>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          data-testid="guide-intro-open"
          onClick={() => {
            dismiss();
            onOpenGuide();
          }}
          className="flex h-8 items-center gap-1 rounded-full bg-gold px-3 text-[12px] font-bold text-base-950 transition hover:brightness-110 active:scale-95"
        >
          <BookOpen className="size-3.5" />
          查看完整教程
        </button>
        <button
          type="button"
          data-testid="guide-intro-dismiss"
          onClick={dismiss}
          className="flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] text-ivory-200/75 ring-1 ring-ivory-200/20 transition hover:text-ivory-50"
        >
          <Check className="size-3.5" />
          知道了
        </button>
      </div>
    </div>
  );
}
