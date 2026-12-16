// 一夜狼人杀舞台上方的两条醒目信息条（只读快照推导出的视图模型，不发命令）：
// - IdentityFocusBar：对局中（夜晚 / 讨论 / 投票）「我的身份焦点条」——本人初始身份、目前掌握的变动线索、每条夜晚见闻的可点说明徽标；
// - ResolutionChain：结算时的因果链——我的「初始 → 最终」、全员总览、按顺序编号的换位与猎人连带步骤。
// 所有可点元素都是独立按钮，不嵌在席位按钮里；点开即弹出中文说明。
import { ROLE_DICTIONARY, type RoleId, type SeatId, type Team } from '@online/shared';
import { ArrowLeftRight, ArrowRight, Eye, EyeOff, Info, SkipForward, TriangleAlert, Users } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';
import { AutoMarquee } from '../../components/AutoMarquee';
import { BadgeItem, BadgeRow, FocusShell } from '../../components/FocusBar';
import { ExplainBadge, InfoPopover, type InfoTone } from '../../components/InfoPopover';
import { oneNightSkillOf } from '../../lib/game-guides';
import { cn } from '../../lib/utils';
import { RoleGlyph, RoleToken } from './RoleToken';
import {
  captionText,
  circled,
  resolutionSteps,
  revealCaption,
  revealOverview,
  roleName,
  type IdentityFocus,
  type MemoryChip,
  type RevealView,
  type SeatInfo,
} from './view-model';

const TEAM_TONE: Record<Team, InfoTone> = { WEREWOLF: 'wolf', VILLAGE: 'good', TANNER: 'tanner' };
export const toneOfRole = (role: RoleId): InfoTone => TEAM_TONE[ROLE_DICTIONARY[role].team];

/** 点开看本人身份的完整说明（阵营、技能、怎么结算）。 */
function RoleExplain({ role, status, note, children }: { role: RoleId; status: string | null; note: string | null; children: ReactElement }) {
  const def = ROLE_DICTIONARY[role];
  return (
    <InfoPopover
      title={def.nameZh}
      tag={def.teamNameZh}
      tone={toneOfRole(role)}
      icon={<RoleToken role={role} size={34} />}
      body={oneNightSkillOf(role)}
      points={['按天亮时的最终身份结算输赢：夜里被换走身份的人，阵营也跟着变。', ...(status ? [`你目前掌握的线索：${status}`] : []), ...(note ? [note] : [])]}
      side="bottom"
      align="start"
    >
      {children}
    </InfoPopover>
  );
}

function chipGlyph(chip: MemoryChip): ReactNode {
  switch (chip.kind) {
    case 'seen':
      return chip.roles[0] ? <RoleGlyph role={chip.roles[0]} size={16} /> : <Eye className="size-3.5" />;
    case 'robbed':
      return <RoleGlyph role={chip.got} size={16} />;
    case 'allies':
      return <RoleGlyph role={chip.role} size={16} />;
    case 'troubled':
    case 'drunk':
      return <ArrowLeftRight className="size-3.5" strokeWidth={2.6} />;
    case 'skipped':
      return <SkipForward className="size-3.5" />;
  }
}

function chipTone(chip: MemoryChip): InfoTone {
  switch (chip.kind) {
    case 'seen':
      return chip.roles.includes('WEREWOLF') ? 'wolf' : chip.roles.includes('TANNER') ? 'tanner' : 'good';
    case 'robbed':
      return toneOfRole(chip.got);
    case 'allies':
      return toneOfRole(chip.role);
    case 'troubled':
      return 'gold';
    case 'drunk':
      return 'warn';
    case 'skipped':
      return 'off';
  }
}

/** 夜晚见闻徽标：常驻短词，点开看到「看到了什么 + 意味着什么」。 */
export function MemoryBadge({ chip }: { chip: MemoryChip }) {
  const warn = (chip.kind === 'seen' || chip.kind === 'robbed') && chip.mayChange;
  return (
    <BadgeItem>
      <ExplainBadge
        label={chip.label}
        glyph={chipGlyph(chip)}
        tone={chipTone(chip)}
        warn={warn}
        title={chip.title}
        tag="仅你可见"
        body={chip.tip}
        points={chip.hint ? [chip.hint] : undefined}
      />
    </BadgeItem>
  );
}

// ------------------------------------------------------------------ 对局中：我的身份焦点条

export function IdentityFocusBar({
  focus,
  chips,
  covered,
  onToggleCover,
}: {
  focus: IdentityFocus;
  chips: readonly MemoryChip[];
  covered: boolean;
  onToggleCover: () => void;
}) {
  const init = focus.initial;
  const def = ROLE_DICTIONARY[init];
  return (
    <FocusShell testId="werewolf-identity-focus">
      <div className="flex min-w-0 items-center gap-2.5 md:flex-1">
        {covered ? (
          <button
            type="button"
            data-testid="my-initial-role"
            data-role={init}
            aria-label="我的身份已遮住，点击重新显示"
            onClick={onToggleCover}
            className="relative grid size-11 shrink-0 place-items-center rounded-full transition active:scale-95"
          >
            <span className="grid size-10 place-items-center rounded-full bg-base-900 ring-1 ring-ivory-200/25">
              <EyeOff className="size-5 text-ivory-200/70" />
            </span>
          </button>
        ) : (
          <RoleExplain role={init} status={focus.statusZh} note={focus.note?.text ?? null}>
            <button
              type="button"
              data-testid="my-initial-role"
              data-role={init}
              aria-label={`我的初始身份：${def.nameZh}，点击查看说明`}
              className="relative grid size-11 shrink-0 place-items-center rounded-full transition active:scale-95"
            >
              <RoleToken role={init} size={40} showLabel />
            </button>
          </RoleExplain>
        )}

        <div className="min-w-0 flex-1 leading-tight" aria-live="polite">
          {covered ? (
            <>
              <div className="text-[11.5px] text-ivory-200/70">身份已遮住</div>
              <AutoMarquee as="div" className="text-[13px] font-bold text-ivory-100">点右侧眼睛或自己的席位重新显示</AutoMarquee>
            </>
          ) : (
            <>
              <AutoMarquee as="div" className="text-[11.5px] text-ivory-200/75">
                初始身份：<span className="font-bold text-ivory-50">{def.nameZh}</span>（{def.teamNameZh}）
              </AutoMarquee>
              <FocusStatus focus={focus} />
            </>
          )}
        </div>

        <button
          type="button"
          onClick={onToggleCover}
          aria-label={covered ? '显示我的身份' : '遮住我的身份'}
          className="grid size-9 shrink-0 place-items-center rounded-full bg-base-950/70 text-ivory-200/80 ring-1 ring-ivory-200/20 transition hover:text-ivory-50 active:scale-95"
        >
          {covered ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
        </button>
      </div>

      {!covered && (chips.length > 0 || focus.note) && (
        <BadgeRow label="我的夜晚见闻">
          {focus.note && (
            <BadgeItem>
              <ExplainBadge
                label={focus.note.label}
                glyph={focus.note.warn ? <TriangleAlert className="size-3.5" /> : <Info className="size-3.5" />}
                tone={focus.note.warn ? 'warn' : 'gold'}
                title="身份提醒"
                tag="仅你可见"
                body={focus.note.text}
              />
            </BadgeItem>
          )}
          {chips.map((c) => (
            <MemoryBadge key={c.key} chip={c} />
          ))}
        </BadgeRow>
      )}
    </FocusShell>
  );
}

/** 主状态行：发生变动时「初始 → 现持 / 终态」用金色箭头与金字突出。 */
function FocusStatus({ focus }: { focus: IdentityFocus }) {
  const init = roleName(focus.initial);
  const arrow = <ArrowRight className="mx-0.5 inline size-4 shrink-0 text-gold" strokeWidth={3} />;
  let body: ReactNode;
  switch (focus.kind) {
    case 'robbed':
      body = (
        <>
          <span className="shrink-0">初始：{init}</span>
          {arrow}
          <AutoMarquee className="min-w-0">
            现持：<span className="text-gold">{focus.current ? roleName(focus.current) : '？'}</span>
          </AutoMarquee>
        </>
      );
      break;
    case 'insomniac':
      body = (
        <>
          <span className="shrink-0">初始：{init}</span>
          {arrow}
          <AutoMarquee className="min-w-0">
            终态：<span className={focus.changed ? 'text-gold' : undefined}>{focus.changed && focus.current ? roleName(focus.current) : `仍是${init}`}</span>
          </AutoMarquee>
        </>
      );
      break;
    case 'drunk':
      body = (
        <>
          <span className="shrink-0">初始：{init}</span>
          {arrow}
          <AutoMarquee className="min-w-0 text-gold">已与{focus.swapZh}换位（新身份未知）</AutoMarquee>
        </>
      );
      break;
    case 'troubled':
      body = (
        <AutoMarquee className="min-w-0">
          初始：{init} · 已互换 <span className="text-gold">{focus.swapZh}</span>
        </AutoMarquee>
      );
      break;
    case 'steady':
      body = <AutoMarquee className="min-w-0">暂无本人变动线索，按「{init}」身份推理</AutoMarquee>;
      break;
  }
  return (
    <div title={focus.statusZh} className={cn('flex min-w-0 items-center text-[13.5px] font-bold text-ivory-50', focus.changed && 'drop-shadow-[0_0_8px_rgba(208,173,102,0.35)]')}>
      {body}
    </div>
  );
}

// ------------------------------------------------------------------ 结算：因果链

export function ResolutionChain({ reveal, seats, mySeat }: { reveal: RevealView; seats: readonly SeatInfo[]; mySeat: SeatId | null }) {
  const steps = resolutionSteps(reveal, seats);
  const overview = revealOverview(reveal, seats);
  const me = mySeat ? seats.find((s) => s.seatId === mySeat) : undefined;
  const myCaption = mySeat ? revealCaption(reveal, mySeat) : null;
  const myInitial: RoleId | undefined = mySeat ? reveal.initialRole[mySeat] : undefined;
  const myFinal: RoleId | undefined = mySeat ? reveal.currentRole[mySeat] : undefined;
  const won = me?.playerId ? reveal.winnerPlayerIds.has(me.playerId) : false;
  return (
    <FocusShell testId="werewolf-resolution-chain">
      <div className="flex min-w-0 items-center gap-2 md:flex-none">
        <span className="shrink-0 font-serif text-[14px] font-bold tracking-wider text-gold">结算因果</span>
        <AutoMarquee className="min-w-0 text-[11.5px] text-ivory-200/70">按发生顺序：谁把谁换成了谁</AutoMarquee>
      </div>
      <BadgeRow label="结算因果链">
        {myCaption && myInitial && myFinal && (
          <BadgeItem>
            <ExplainBadge
              testId="my-initial-role"
              dataRole={myInitial}
              label={`我：${captionText(myCaption)}`}
              glyph={<RoleGlyph role={myFinal} size={16} />}
              tone={toneOfRole(myFinal)}
              title="我的身份"
              tag={won ? '本局获胜' : '本局落败'}
              body={
                myInitial === myFinal
                  ? `你的身份没有被换过，最终仍是「${roleName(myFinal)}」，按${ROLE_DICTIONARY[myFinal].teamNameZh}结算。`
                  : `你开局是「${roleName(myInitial)}」，夜里被换成了「${roleName(myFinal)}」，按${ROLE_DICTIONARY[myFinal].teamNameZh}结算。`
              }
            />
          </BadgeItem>
        )}
        <BadgeItem>
          <ExplainBadge
            label="全员总览"
            glyph={<Users className="size-3.5" />}
            tone="neutral"
            title="结算总览"
            body="每个席位：初始身份 → 最终身份 · 存活 / 出局 · 胜 / 负；中央席列在最后。"
            points={overview}
          />
        </BadgeItem>
        {steps.length === 0 ? (
          <span role="listitem" className="shrink-0 px-1 text-[11.5px] text-ivory-200/60">
            夜里没有发生换位
          </span>
        ) : (
          steps.map((s) => (
            <BadgeItem key={s.key}>
              <ExplainBadge
                label={`${circled(s.order)} ${s.label}`}
                glyph={<RoleGlyph role={s.role} size={16} />}
                tone={s.role === 'HUNTER' ? 'amber' : 'gold'}
                title={s.title}
                body={s.detail}
              />
            </BadgeItem>
          ))
        )}
      </BadgeRow>
    </FocusShell>
  );
}
