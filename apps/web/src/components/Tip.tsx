// 复制自定稿原型 Marks.tsx 的 Tip：Radix Tooltip 轻提示。
import * as Tooltip from '@radix-ui/react-tooltip';
import type { ReactNode } from 'react';

export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return (
    <Tooltip.Root delayDuration={150}>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={5}
          className="z-50 max-w-[260px] rounded-md bg-base-800 px-2 py-1 text-xs text-ivory-100 shadow-[var(--shadow-float)] ring-1 ring-ivory-200/15"
        >
          {text}
          <Tooltip.Arrow className="fill-base-800" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
