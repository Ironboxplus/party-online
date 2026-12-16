// 玩法教程抽屉（大厅每款游戏的「玩法教程」、房内顶栏与新手速览条共用）：
// 四个分页「快速流程 / 身份图鉴 / 胜负与答疑 / 语音与聊天」，数据来自 lib/game-guides。
// 手机端为底部抽屉，宽屏为右侧抽屉；只在首次打开时懒加载（含身份纹章美术），不进大厅首屏分包。
import * as Dialog from '@radix-ui/react-dialog';
import { AVALON_ROLE_IDS, type AvalonRoleId, type ClassicRoleId, type PlayableGameId, type RoleId } from '@online/shared';
import { motion } from 'motion/react';
import {
  Activity,
  Bomb,
  BookOpen,
  Brush,
  CircleDot,
  Compass,
  Flag,
  Ghost,
  Lightbulb,
  ListOrdered,
  MapPin,
  MessageCircle,
  Mic,
  Moon,
  Pickaxe,
  Rainbow,
  Skull,
  Snowflake,
  Sparkles,
  VenetianMask,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import {
  GAME_GUIDES,
  GUIDE_TABS,
  type GameGuideDef,
  type GuideCampTone,
  type GuideRole,
  type GuideTabId,
  type GuideTipKind,
} from '../lib/game-guides';
import { cn } from '../lib/utils';
import { AutoMarquee } from './AutoMarquee';
import { AvalonRoleToken } from '../plugins/avalon/AvalonRoleToken';
import { ClassicRoleToken } from '../plugins/classic-werewolf/ClassicRoleToken';
import { RoleToken } from '../plugins/werewolf/RoleToken';

export interface GameGuideSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly gameId: PlayableGameId;
  /** 每次打开时停留的分页。 */
  readonly initialTab?: GuideTabId;
}

const TONE_COLOR: Record<GuideCampTone, string> = {
  wolf: '#c4553a',
  village: '#5b7fc0',
  tanner: '#a8743f',
  god: '#c9a04e',
  neutral: '#8b93a3',
  spy: '#b8566e',
};

export function GameGuideSheet({ open, onOpenChange, gameId, initialTab = 'steps' }: GameGuideSheetProps) {
  const guide = GAME_GUIDES[gameId];
  const [tab, setTab] = useState<GuideTabId>(initialTab);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab, gameId]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
        <Dialog.Content
          data-testid="game-guide-sheet"
          data-game-id={gameId}
          className="glass fixed inset-x-0 bottom-0 z-[71] flex max-h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl text-ivory-100 shadow-[var(--shadow-float)] md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[480px] md:rounded-none md:rounded-l-2xl"
        >
          <header className="relative flex shrink-0 items-start gap-3 overflow-hidden border-b border-ivory-200/10 px-4 pb-3 pt-4">
            <GuideOrbit />
            <span className="relative grid size-10 shrink-0 place-items-center rounded-full bg-base-950/70 text-gold ring-1 ring-gold/40">
              <BookOpen className="size-[18px]" />
            </span>
            <div className="relative min-w-0 flex-1">
              <Dialog.Title className="font-serif text-[17px] font-bold tracking-wider">玩法教程 · {guide.title}</Dialog.Title>
              <Dialog.Description className="mt-0.5 text-[12px] text-ivory-200/65">{guide.players}</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                data-testid="game-guide-close"
                aria-label="关闭教程"
                className="relative grid size-11 shrink-0 place-items-center rounded-full text-ivory-200/70 ring-1 ring-ivory-200/15 hover:text-ivory-50"
              >
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </header>

          <div role="tablist" aria-label="教程分页" className="grid shrink-0 grid-cols-4 gap-1 border-b border-ivory-200/8 px-2 py-2">
            {GUIDE_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`game-guide-tab-${t.id}`}
                data-testid={`game-guide-tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls="game-guide-panel"
                onClick={() => setTab(t.id)}
                className={cn(
                  'relative h-11 min-w-0 truncate rounded-lg px-1 text-[13px] font-semibold transition',
                  tab === t.id ? 'text-base-950' : 'text-ivory-200/70 hover:text-ivory-50',
                )}
              >
                {tab === t.id && (
                  <motion.span layoutId="guide-tab-pill" className="absolute inset-0 rounded-lg bg-gold" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />
                )}
                <AutoMarquee className="relative">{t.label}</AutoMarquee>
              </button>
            ))}
          </div>

          <div
            id="game-guide-panel"
            role="tabpanel"
            data-testid="game-guide-panel"
            data-tab={tab}
            aria-labelledby={`game-guide-tab-${tab}`}
            className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 py-3 pb-[max(16px,env(safe-area-inset-bottom))]"
          >
            {tab === 'steps' && <StepsPanel guide={guide} />}
            {tab === 'roles' && <RolesPanel guide={guide} />}
            {tab === 'rules' && <RulesPanel guide={guide} />}
            {tab === 'voice' && <VoicePanel guide={guide} />}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 抬头背景的星盘弧线（纯装饰）。 */
function GuideOrbit() {
  return (
    <svg className="pointer-events-none absolute -right-10 -top-16 size-[200px] opacity-50" viewBox="0 0 200 200" aria-hidden>
      <circle cx={100} cy={100} r={92} fill="none" stroke="rgba(208,173,102,0.28)" strokeWidth={1} />
      <circle cx={100} cy={100} r={66} fill="none" stroke="rgba(142,166,230,0.22)" strokeWidth={1} strokeDasharray="2 6" />
      <circle cx={100} cy={100} r={40} fill="none" stroke="rgba(208,173,102,0.18)" strokeWidth={1} />
      <circle cx={165} cy={35} r={3} fill="#d0ad66" />
      <circle cx={53} cy={146} r={2} fill="#8ea6e6" />
    </svg>
  );
}

function StepsPanel({ guide }: { guide: GameGuideDef }) {
  return (
    <div className="flex flex-col gap-3.5">
      <section className="rounded-xl border-l-2 border-gold/75 bg-base-950/60 px-3.5 py-3 ring-1 ring-gold/20">
        <div className="flex items-center gap-1.5 text-[12px] font-bold tracking-wider text-gold">
          <Sparkles className="size-3.5 shrink-0" aria-hidden />
          <span>故事背景</span>
        </div>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-ivory-100/90">{guide.background}</p>
      </section>

      <section className="rounded-xl bg-base-950/50 px-3.5 py-3 ring-1 ring-ivory-200/10">
        <div className="flex items-center gap-1.5 text-[12px] font-bold tracking-wider text-ivory-50">
          <Compass className="size-3.5 shrink-0 text-gold/85" aria-hidden />
          <span>游戏简介</span>
        </div>
        <p className="mt-1.5 text-[12.5px] leading-relaxed text-ivory-200/85">{guide.overview}</p>
      </section>

      <section className="flex flex-col gap-2.5">
        <div className="flex items-center gap-1.5 px-0.5 text-[12px] font-bold tracking-wider text-ivory-50">
          <ListOrdered className="size-3.5 shrink-0 text-gold/85" aria-hidden />
          <span>玩法流程</span>
        </div>
        <ol className="relative flex flex-col gap-3 pl-1">
          <span className="pointer-events-none absolute bottom-4 left-[17px] top-4 w-px bg-gradient-to-b from-gold/60 via-gold/25 to-transparent" aria-hidden />
          {guide.quickSteps.map((s, i) => (
            <li key={s.title} className="relative flex min-w-0 gap-3">
              <span className="tabular relative grid size-[28px] shrink-0 place-items-center rounded-full bg-base-900 font-mono text-[13px] font-bold text-gold ring-1 ring-gold/50">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="text-[14px] font-bold text-ivory-50">{s.title}</div>
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-ivory-200/75">{s.detail}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function RolesPanel({ guide }: { guide: GameGuideDef }) {
  return (
    <ul className="flex flex-col gap-2">
      {guide.roles.map((r) => (
        <li key={r.id} data-testid={`game-guide-role-${r.id}`} className="flex min-w-0 items-start gap-3 rounded-xl bg-base-950/45 px-2.5 py-2 ring-1 ring-ivory-200/8">
          <GuideRoleIcon gameId={guide.gameId} role={r} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <span className="text-[14px] font-bold text-ivory-50">{r.name}</span>
              <span
                className="shrink-0 rounded-full px-1.5 text-[10px] font-semibold ring-1"
                style={{ color: TONE_COLOR[r.tone], ['--tw-ring-color' as string]: `${TONE_COLOR[r.tone]}66` }}
              >
                {r.camp}
              </span>
            </div>
            <p className="mt-0.5 text-[12px] leading-relaxed text-ivory-200/70">{r.skill}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** 没有专属纹章美术的游戏，按「游戏 → 本地标识」取图标；按游戏分组，避免不同游戏的同名标识互相覆盖。 */
const LOCAL_ROLE_ICON: Partial<Record<PlayableGameId, Record<string, ReactNode>>> = {
  spyfall: {
    civilian: <MapPin className="size-[18px]" />,
    spy: <VenetianMask className="size-[18px]" />,
  },
  'draw-guess': {
    drawer: <Brush className="size-[18px]" />,
    guesser: <Lightbulb className="size-[18px]" />,
  },
  'bubble-battle': {
    normal: <CircleDot className="size-[18px]" />,
    bomb: <Bomb className="size-[18px]" />,
    rainbow: <Rainbow className="size-[18px]" />,
    ice: <Snowflake className="size-[18px]" />,
  },
  'mega-minesweeper': {
    reveal: <Pickaxe className="size-[18px]" />,
    flag: <Flag className="size-[18px]" />,
    chord: <Zap className="size-[18px]" />,
    mine: <Skull className="size-[18px]" />,
  },
};

const isAvalonRole = (id: string): id is AvalonRoleId => (AVALON_ROLE_IDS as readonly string[]).includes(id);

function GuideRoleIcon({ gameId, role }: { gameId: PlayableGameId; role: GuideRole }) {
  if (gameId === 'one-night-werewolf') return <RoleToken role={role.id as RoleId} size={40} />;
  if (gameId === 'classic-werewolf') return <ClassicRoleToken role={role.id as ClassicRoleId} size={40} />;
  if (gameId === 'avalon' && isAvalonRole(role.id)) return <AvalonRoleToken role={role.id} size={40} />;
  const color = TONE_COLOR[role.tone];
  return (
    <span
      className="grid size-10 shrink-0 place-items-center rounded-full bg-base-900"
      style={{ color, boxShadow: `inset 0 0 0 2px ${color}88, 0 0 0 1px rgba(0,0,0,0.4)` }}
    >
      {LOCAL_ROLE_ICON[gameId]?.[role.id]}
    </span>
  );
}

function RulesPanel({ guide }: { guide: GameGuideDef }) {
  return (
    <dl className="flex flex-col gap-2.5">
      {guide.keyRules.map((r) => (
        <div key={r.question} className="rounded-xl bg-base-950/45 px-3 py-2.5 ring-1 ring-ivory-200/8">
          <dt className="flex items-start gap-1.5 text-[13.5px] font-bold text-ivory-50">
            <span className="mt-[7px] size-1.5 shrink-0 rotate-45 bg-gold" aria-hidden />
            {r.question}
          </dt>
          <dd className="mt-1 pl-3 text-[12.5px] leading-relaxed text-ivory-200/75">{r.answer}</dd>
        </div>
      ))}
    </dl>
  );
}

const TIP_ICON: Record<GuideTipKind, ReactNode> = {
  night: <Moon className="size-3.5" />,
  dead: <Ghost className="size-3.5" />,
  mic: <Mic className="size-3.5" />,
  chat: <MessageCircle className="size-3.5" />,
  route: <Activity className="size-3.5" />,
  sound: <Volume2 className="size-3.5" />,
};

function VoicePanel({ guide }: { guide: GameGuideDef }) {
  return (
    <ul className="flex flex-col gap-2">
      {guide.voiceAndChatTips.map((tip) => (
        <li key={tip.text} data-tip-kind={tip.kind} className="flex min-w-0 items-start gap-2.5 rounded-xl bg-base-950/45 px-3 py-2.5 ring-1 ring-ivory-200/8">
          <span className="grid size-7 shrink-0 place-items-center rounded-full bg-base-900 text-[#8ea6e6] ring-1 ring-[#8ea6e6]/35">{TIP_ICON[tip.kind]}</span>
          <p className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-ivory-100/85">{tip.text}</p>
        </li>
      ))}
    </ul>
  );
}
