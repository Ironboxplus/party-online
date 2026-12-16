// 「点一下就有说明」的通用原语（基于已引入的 Radix Popover，与语音诊断、公屏面板同一套弹出层）：
// - InfoPopover：包住任意一个可点击元素（按钮 / 角色圆章 / 角标），手机单点、电脑点击或回车即弹出暗色星盘说明卡片；
// - ExplainBadge：「图标 + 2–4 字中文短词」的徽标，点开看完整解释（代表什么、怎么来的、对局势有什么影响）。
// 触发器本身就是 <button>：不要把它放进另一个 <button>（例如可点选的席位圆盘）里；席位边缘的角标是席位按钮的兄弟节点，可以直接用。
import * as Popover from '@radix-ui/react-popover';
import { TriangleAlert } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { AutoMarquee } from './AutoMarquee';
import { cn } from '../lib/utils';

/** 说明卡片与徽标的配色（阵营 / 状态）。 */
export type InfoTone = 'wolf' | 'good' | 'gold' | 'amber' | 'blood' | 'tanner' | 'violet' | 'teal' | 'speak' | 'warn' | 'neutral' | 'off';

/** 文本徽标：半透明底 + 同色细环，用在焦点条、动作区与列表里。 */
const CHIP_TONE: Record<InfoTone, string> = {
  wolf: 'bg-[#c4553a]/18 text-[#f6c6b8] ring-[#c4553a]/60',
  good: 'bg-[#5b7fc0]/18 text-[#cddaf5] ring-[#5b7fc0]/60',
  gold: 'bg-gold/15 text-gold ring-gold/60',
  amber: 'bg-amber/15 text-amber ring-amber/60',
  blood: 'bg-[#8e2f22]/40 text-[#f3dcb0] ring-[#c4553a]/60',
  tanner: 'bg-[#a8743f]/20 text-[#ecc89f] ring-[#a8743f]/60',
  violet: 'bg-[#6d5a9e]/25 text-[#dcd2f6] ring-[#8f7cc6]/60',
  teal: 'bg-[#2b6f86]/30 text-[#c7f0ff] ring-[#4fa3bf]/60',
  speak: 'bg-speak/15 text-speak ring-speak/55',
  warn: 'bg-warn/15 text-warn ring-warn/55',
  neutral: 'bg-base-900/80 text-ivory-100 ring-ivory-200/25',
  off: 'bg-base-950/50 text-ivory-200/55 ring-ivory-200/15',
};

/** 席位边缘的实心小角标：高对比实色底 + 深色描边，压在星盘上也清楚。 */
const RIM_TONE: Record<InfoTone, string> = {
  wolf: 'bg-[#c4553a] text-ivory-50',
  good: 'bg-[#5b7fc0] text-ivory-50',
  gold: 'bg-gold text-base-950',
  amber: 'bg-amber text-base-950',
  blood: 'bg-[#8e2f22] text-[#f3dcb0]',
  tanner: 'bg-[#a8743f] text-ivory-50',
  violet: 'bg-[#6d5a9e] text-ivory-50',
  teal: 'bg-[#2b6f86] text-[#c7f0ff]',
  speak: 'bg-speak text-base-950',
  warn: 'bg-warn text-base-950',
  neutral: 'bg-base-800 text-ivory-100',
  off: 'bg-base-800 text-ivory-200/80',
};

export interface InfoContent {
  /** 卡片标题。 */
  readonly title: string;
  /** 标题旁的阵营 / 类别标签（例如「狼人阵营」）。 */
  readonly tag?: string | null;
  readonly tone?: InfoTone;
  /** 标题前的图形（角色圆章、图标）。 */
  readonly icon?: ReactNode;
  /** 正文：一段说明。 */
  readonly body?: ReactNode;
  /** 正文下方的要点列表。 */
  readonly points?: readonly string[];
}

export interface InfoPopoverProps extends InfoContent {
  /** 触发元素：必须是单个可聚焦元素（通常是 <button>）。 */
  readonly children: ReactElement;
  readonly side?: 'top' | 'bottom' | 'left' | 'right';
  readonly align?: 'start' | 'center' | 'end';
}

export function InfoPopover({ title, tag, tone = 'neutral', icon, body, points, children, side = 'bottom', align = 'center' }: InfoPopoverProps) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-testid="info-popover-content"
          side={side}
          align={align}
          sideOffset={8}
          collisionPadding={12}
          className="z-[90] w-[min(300px,calc(100vw-24px))] rounded-2xl bg-[#171b26] p-3 text-ivory-100 shadow-[var(--shadow-float)] outline-none ring-1 ring-gold/45"
        >
          <div className="flex min-w-0 items-center gap-2">
            {icon && <span className="grid shrink-0 place-items-center">{icon}</span>}
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span className="min-w-0 break-words font-serif text-[15px] font-bold leading-snug tracking-wider text-ivory-50">{title}</span>
              {tag && <span className={cn('shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-bold ring-1', CHIP_TONE[tone])}>{tag}</span>}
            </div>
          </div>
          {body && <div className="mt-1.5 break-words text-[12.5px] leading-relaxed text-ivory-200/90">{body}</div>}
          {points && points.length > 0 && (
            <ul className="mt-1.5 flex max-h-[45dvh] flex-col gap-1 overflow-y-auto overflow-x-hidden text-[12px] leading-snug text-ivory-200/85">
              {points.map((p, i) => (
                <li key={`${i}-${p}`} className="flex gap-1.5">
                  <span className="mt-[7px] size-1 shrink-0 rounded-full bg-gold/70" />
                  <span className="min-w-0 break-words">{p}</span>
                </li>
              ))}
            </ul>
          )}
          <Popover.Arrow className="fill-[#171b26]" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface ExplainBadgeProps extends InfoContent {
  /** 徽标上常驻的短词（2–4 个汉字为宜）。 */
  readonly label: string;
  /** 徽标上的小图形。 */
  readonly glyph?: ReactNode;
  /** 带警示角标（例如「之后可能又被换走」）。 */
  readonly warn?: boolean;
  /** chip：焦点条 / 列表里的文本徽标；rim：席位边缘的实心小角标。 */
  readonly variant?: 'chip' | 'rim';
  readonly testId?: string;
  readonly dataRole?: string;
  readonly className?: string;
  readonly side?: 'top' | 'bottom' | 'left' | 'right';
}

/** 图标 + 中文短词的说明徽标，点开弹出完整解释。 */
export function ExplainBadge({ label, glyph, warn, variant = 'chip', testId, dataRole, className, side, ...info }: ExplainBadgeProps) {
  const tone = info.tone ?? 'neutral';
  return (
    <InfoPopover {...info} side={side}>
      <button
        type="button"
        data-testid={testId}
        data-role={dataRole}
        aria-label={`${info.title}：${label}，点击查看说明`}
        className={cn(
          'flex max-w-full shrink-0 items-center whitespace-nowrap rounded-full transition active:scale-95',
          variant === 'chip'
            ? cn('h-7 gap-1 pl-1.5 pr-2.5 text-[11.5px] font-semibold ring-1 hover:brightness-125', CHIP_TONE[tone])
            : cn('h-[20px] min-w-[20px] justify-center gap-0.5 px-1 text-[10px] font-black leading-none ring-2 ring-base-950', RIM_TONE[tone]),
          className,
        )}
      >
        {glyph && <span className="grid shrink-0 place-items-center">{glyph}</span>}
        {label && <AutoMarquee className="min-w-0">{label}</AutoMarquee>}
        {warn && <TriangleAlert className="size-3 shrink-0 text-warn" strokeWidth={2.6} />}
      </button>
    </InfoPopover>
  );
}
