// 三款身份推理游戏（一夜狼人杀 / 经典狼人杀 / 阿瓦隆）共用的「我的身份焦点条」外壳：
// 贴在阶段条下方、圆台上方的金边暗底卡片。主行固定 44px：身份纹章 + 两行字（身份 / 状态）；
// 有私密信息时手机上多一行 28px 的可点说明徽标（单行横滑，不撑宽页面），宽屏并入同一行靠右换行。
import type { ReactNode } from 'react';

export function FocusShell({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <section data-testid={testId} className="shrink-0 border-b bg-base-950/85 px-2 py-1 md:px-5">
      <div className="mx-auto flex min-w-0 max-w-[980px] flex-col gap-1 rounded-2xl bg-[linear-gradient(100deg,rgba(208,173,102,0.16),rgba(24,28,36,0.92)_42%)] px-2 py-1 shadow-[0_6px_18px_-10px_rgba(208,173,102,0.6)] ring-1 ring-gold/60 md:flex-row md:items-center md:gap-3 md:px-3">
        {children}
      </div>
    </section>
  );
}

/** 一排说明徽标：手机上单行横滑（不撑宽页面），宽屏换行靠右。子元素各自包一层 role="listitem"。 */
export function BadgeRow({ children, label, testId }: { children: ReactNode; label: string; testId?: string }) {
  return (
    <div
      role="list"
      aria-label={label}
      data-testid={testId}
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto overscroll-x-contain pb-0.5 [scrollbar-width:none] md:max-w-[58%] md:flex-wrap md:justify-end md:overflow-visible md:pb-0"
    >
      {children}
    </div>
  );
}

/** 徽标行里的一项。 */
export function BadgeItem({ children }: { children: ReactNode }) {
  return (
    <span role="listitem" className="flex shrink-0">
      {children}
    </span>
  );
}
