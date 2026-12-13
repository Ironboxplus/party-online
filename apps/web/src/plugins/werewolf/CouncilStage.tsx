// 移植自定稿原型 components/CouncilStage.tsx：月夜议事圆台。
// 同心星盘环上的三个圆形席位 + 中央三枚封印；准备、夜晚查验 / 窃取 / 调换、白天说话环、投票光束、
// 结算真相与因果弧都在同一坐标里，不切页。数据全部来自服务端快照推导出的视图模型。
import { CENTER_SEAT_IDS, type CenterSeatId, type KnowledgeRecord, type PlayerSeatId, type RoleId, type SeatId } from '@online/shared';
import { AnimatePresence, motion } from 'motion/react';
import { Hourglass, RotateCcw, Trophy, X } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { arc, isFlat, pathOf, placeLabel, sample, type Box, type Curve, type Pt, type Rect } from '../../lib/geometry';
import { cn } from '../../lib/utils';
import type { SeatVoice } from '../../components/SeatMarks';
import { NamePill, OutcomeMark, VoteChip, VotePips } from './Marks';
import { RoleToken, WOLF } from './RoleToken';
import { SealNode } from './SealNode';
import { SeatColumn, SeatNode, type NodeTarget, type SeatFace } from './SeatNode';
import {
  CENTER_LABEL,
  isNightStage,
  roleName,
  type Flash,
  type Flight,
  type Interaction,
  type RevealView,
  type SeatInfo,
  type SeatPosition,
  type StagePhase,
  type Sticker,
} from './view-model';

export interface CouncilStageProps {
  stage: StagePhase;
  seats: readonly SeatInfo[];
  deck: readonly RoleId[];
  myInitialRole: RoleId | null;
  knowledge: readonly KnowledgeRecord[];
  readyToVote: ReadonlySet<string>;
  voted: ReadonlySet<string>;
  myVote: SeatId | null;
  voiceOf: (seat: SeatInfo) => SeatVoice;
  interaction: Interaction;
  draft: readonly SeatId[];
  aim: PlayerSeatId | null;
  covered: boolean;
  flash: Flash | null;
  flight: Flight | null;
  stickers: Partial<Record<SeatId, Sticker>>;
  wolfAllySeats: readonly PlayerSeatId[];
  reveal: RevealView | null;
  isHost: boolean;
  onSlot: (s: SeatId) => void;
  onToggleCover: () => void;
  onToggleReady: (() => void) | null;
  onFlightDone: () => void;
  onReturnLobby: () => void;
}

type Hover = { kind: 'slot'; slot: SeatId } | { kind: 'arc'; id: string } | null;

interface ArcSpec {
  id: string;
  curve: Curve;
  color: string;
  dashed: boolean;
  width: number;
  arrows: 'end' | 'both' | 'none';
  related: SeatId[];
  flow?: boolean;
  chip?: ReactNode;
  hoverable?: boolean;
}

// ------------------------------------------------------------------ 锚点测量

function useAnchors(ref: RefObject<HTMLDivElement | null>, signature: string) {
  const [boxes, setBoxes] = useState<Record<string, Box>>({});
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const base = el.getBoundingClientRect();
      const out: Record<string, Box> = { stage: { x: base.width / 2, y: base.height / 2, w: base.width, h: base.height } };
      el.querySelectorAll<HTMLElement>('[data-anchor]').forEach((n) => {
        const r = n.getBoundingClientRect();
        const key = n.dataset.anchor;
        if (key) out[key] = { x: r.left - base.left + r.width / 2, y: r.top - base.top + r.height / 2, w: r.width, h: r.height };
      });
      setBoxes((prev) => (JSON.stringify(prev) === JSON.stringify(out) ? prev : out));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    el.querySelectorAll("[data-seat],[data-anchor='dais']").forEach((n) => ro.observe(n));
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [ref, signature]);
  return boxes;
}

// ------------------------------------------------------------------ 主组件

export function CouncilStage(props: CouncilStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover>(null);
  const { reveal, stage, seats } = props;
  const night = isNightStage(stage);
  const signature = `${stage}|${props.knowledge.length}|${reveal ? 1 : 0}|${props.myInitialRole}|${seats.map((s) => s.playerId ?? '-').join(',')}`;
  const boxes = useAnchors(stageRef, signature);

  const arcs = useArcs(props, boxes);
  const related = useMemo(() => {
    if (!hover) return null;
    if (hover.kind === 'slot') {
      const ids = new Set(arcs.filter((a) => a.related.includes(hover.slot)).map((a) => a.id));
      const slots = new Set<SeatId>([hover.slot, ...arcs.filter((a) => ids.has(a.id)).flatMap((a) => a.related)]);
      return { ids, slots };
    }
    const a = arcs.find((x) => x.id === hover.id);
    return { ids: new Set([hover.id]), slots: new Set<SeatId>(a?.related ?? []) };
  }, [hover, arcs]);

  /** 弧线小标避开席位、封印、名字胶囊、封印名和彼此。 */
  const chipSpots = useMemo(() => {
    const obstacles: Rect[] = Object.entries(boxes)
      .filter(([k]) => k.startsWith('node-') || k.startsWith('cap-') || k.startsWith('pill-'))
      .map(([k, b]) => {
        const grow = k.startsWith('node-') ? 18 : 8;
        return { x: b.x, y: b.y, w: b.w + grow, h: b.h + grow };
      });
    const size = { w: (boxes.stage?.w ?? 800) < 600 ? 92 : 104, h: 30 };
    return arcs
      .filter((a) => a.chip)
      .map((a) => {
        const m = placeLabel(a.curve, size, obstacles);
        obstacles.push({ x: m.x, y: m.y, w: size.w + 6, h: size.h + 4 });
        return { a, m };
      });
  }, [arcs, boxes]);

  const votersOf = (target: SeatId) =>
    reveal ? seats.filter((s) => reveal.votes[s.seatId] === target).map((s) => s.color) : [];
  const legal = props.interaction.legal;

  const flashOf = (slot: SeatId) => {
    const f = props.flash;
    const i = f ? f.seats.indexOf(slot) : -1;
    const role = f && i >= 0 ? f.roles[i] : undefined;
    return f && role ? { role, key: f.key } : null;
  };
  const targetOf = (slot: SeatId): NodeTarget => {
    if (props.draft.includes(slot)) return 'selected';
    if (stage === 'vote') {
      if (props.aim === slot || props.myVote === slot) return 'selected';
      return legal.has(slot) ? 'aimable' : null;
    }
    return legal.has(slot) ? 'legal' : null;
  };
  const selIndex = (slot: SeatId) => {
    const i = props.draft.indexOf(slot);
    return i >= 0 && props.interaction.need > 1 ? i + 1 : undefined;
  };
  const initialOf = (slot: SeatId) =>
    reveal ? { role: reveal.initialRole[slot], changed: reveal.initialRole[slot] !== reveal.currentRole[slot] } : null;
  const dimOf = (slot: SeatId) => (related ? !related.slots.has(slot) : false);
  const hiOf = (slot: SeatId) => Boolean(related && reveal && related.slots.has(slot));

  function seal(c: CenterSeatId) {
    const f = flashOf(c);
    const role = reveal ? reveal.currentRole[c] : f ? f.role : null;
    return (
      <SealNode
        key={c}
        slot={c}
        role={role}
        glowKey={reveal ? 1 : f?.key}
        target={targetOf(c)}
        selectedIndex={selIndex(c)}
        sticker={f ? null : props.stickers[c]}
        initial={initialOf(c)}
        compact={Boolean(reveal)}
        dim={dimOf(c)}
        highlight={hiOf(c)}
        ariaLabel={role ? `${CENTER_LABEL[c]}：${roleName(role)}` : `${CENTER_LABEL[c]}封印`}
        onClick={legal.has(c) ? () => props.onSlot(c) : undefined}
        onHover={reveal ? (on) => setHover(on ? { kind: 'slot', slot: c } : null) : undefined}
      />
    );
  }

  function seat(s: SeatInfo) {
    const me = s.isMe;
    const f = flashOf(s.seatId);
    let face: SeatFace = s.playerId ? { kind: 'persona' } : { kind: 'empty' };
    if (reveal) face = { kind: 'role', role: reveal.currentRole[s.seatId], glowKey: 1 };
    else if (f) face = { kind: 'role', role: f.role, glowKey: f.key };
    else if (me && props.myInitialRole) face = props.covered ? { kind: 'covered' } : { kind: 'role', role: props.myInitialRole };
    const onClick = legal.has(s.seatId)
      ? () => props.onSlot(s.seatId)
      : me && stage === 'ready' && props.onToggleReady
        ? props.onToggleReady
        : me && props.myInitialRole && !reveal
          ? props.onToggleCover
          : undefined;
    const shown = face.kind === 'role' ? face.role : null;
    const pid = s.playerId;
    return (
      <SeatColumn key={s.seatId} anchorId={s.seatId} className={cn(seatPos(s.position, Boolean(reveal)), !me && 'flex-col-reverse')}>
        <div
          onPointerEnter={reveal ? () => setHover({ kind: 'slot', slot: s.seatId }) : undefined}
          onPointerLeave={reveal ? () => setHover(null) : undefined}
        >
          <SeatNode
            seat={s}
            face={face}
            voice={props.voiceOf(s)}
            target={targetOf(s.seatId)}
            selectedIndex={selIndex(s.seatId)}
            ready={stage === 'ready' && pid ? (s.member?.isReady ?? false) : null}
            locked={stage === 'vote' && pid !== null && props.voted.has(pid)}
            dead={reveal?.deadSeats.includes(s.seatId)}
            initial={initialOf(s.seatId)}
            sticker={f ? null : props.stickers[s.seatId]}
            dim={dimOf(s.seatId)}
            highlight={hiOf(s.seatId)}
            ariaLabel={`${me ? '我的席位' : `${s.name}的席位`}${shown ? `：${roleName(shown)}` : ''}`}
            onClick={onClick}
          />
        </div>
        <NamePill seat={s}>
          {stage === 'discuss' && pid && props.readyToVote.has(pid) && <VoteChip />}
          {reveal && pid && <OutcomeMark win={reveal.winnerPlayerIds.has(pid)} />}
        </NamePill>
        {reveal && <VotePips voters={votersOf(s.seatId)} />}
      </SeatColumn>
    );
  }

  return (
    <div ref={stageRef} className={cn('relative h-full w-full overflow-hidden', night ? 'council-night' : 'council-day')}>
      <Backdrop night={night} stage={boxes.stage} center={boxes.dais} />

      <svg className="pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-visible">
        {arcs.map((a) => (
          <ArcPath key={a.id} spec={a} faded={Boolean(related && !related.ids.has(a.id))} onHover={(on) => setHover(on ? { kind: 'arc', id: a.id } : null)} />
        ))}
      </svg>

      {/* 中央：准备期是身份池星环，其余阶段是三枚封印 */}
      <div data-anchor="dais" className={cn('absolute left-1/2 z-10 -translate-x-1/2 -translate-y-1/2', reveal ? 'top-[17%] md:top-[50%]' : 'top-[47%]')}>
        {stage === 'ready' ? (
          <IdentityPool deck={props.deck} />
        ) : (
          <div className={cn('flex', reveal ? 'gap-3.5 md:gap-8' : 'gap-4 md:gap-8')}>{CENTER_SEAT_IDS.map(seal)}</div>
        )}
      </div>

      {seats.map(seat)}

      {/* 弧线上的编号小标 */}
      <div className="pointer-events-none absolute inset-0 z-20">
        {chipSpots.map(({ a, m }) => (
          <motion.div
            key={a.id}
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: related && !related.ids.has(a.id) ? 0.2 : 1 }}
            transition={{ type: 'spring', stiffness: 300, damping: 20, delay: 0.2 }}
            className={cn('absolute', a.hoverable && 'pointer-events-auto')}
            style={{ left: m.x, top: m.y, translate: '-50% -50%' }}
            onPointerEnter={a.hoverable ? () => setHover({ kind: 'arc', id: a.id }) : undefined}
            onPointerLeave={a.hoverable ? () => setHover(null) : undefined}
          >
            {a.chip}
          </motion.div>
        ))}
      </div>

      {props.flight && boxes[`node-${props.flight.a}`] && boxes[`node-${props.flight.b}`] && (
        <SwapFlight
          key={props.flight.key}
          a={boxes[`node-${props.flight.a}`]!}
          b={boxes[`node-${props.flight.b}`]!}
          center={boxes.stage}
          onDone={props.onFlightDone}
        />
      )}

      <AnimatePresence>
        {reveal && (
          <ResultBanner
            key="banner"
            reveal={reveal}
            me={seats.find((s) => s.isMe) ?? null}
            isHost={props.isHost}
            onReturnLobby={props.onReturnLobby}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * 席位坐标。手机结算态：三枚封印缩小后上移到两上席之间的横排（封印在本规则里不参与调换，没有弧线），
 * 把中部整片空间让给调换弧、投票箭头和它们的编号标签。
 */
function seatPos(p: SeatPosition, result: boolean) {
  if (p === 'bottom') return result ? 'left-1/2 top-[84%] md:top-[81%]' : 'left-1/2 top-[81%] md:top-[80%]';
  const x = result
    ? p === 'left'
      ? 'left-[18%] md:left-[22%]'
      : 'left-[82%] md:left-[78%]'
    : p === 'left'
      ? 'left-[24%] md:left-[22%]'
      : 'left-[76%] md:left-[78%]';
  return `${x} ${result ? 'top-[39%] md:top-[28%]' : 'top-[22%] md:top-[25%]'}`;
}

// ------------------------------------------------------------------ 背景：同心星盘

/** 固定的伪随机星点，避免每次渲染跳动。 */
const STARS = Array.from({ length: 90 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(1), y: r(2), s: 0.4 + r(3) * 1.1, o: 0.15 + r(4) * 0.5 };
});

function Backdrop({ night, stage, center }: { night: boolean; stage?: Box; center?: Box }) {
  if (!stage) return null;
  const cx = center?.x ?? stage.w / 2;
  const cy = center?.y ?? stage.h / 2;
  const base = Math.min(stage.w, stage.h);
  const line = night ? '#9aa3dc' : '#e9cfb2';
  const rings = [0.22, 0.36, 0.52, 0.7, 0.9, 1.15];
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
      <motion.g initial={false} animate={{ opacity: night ? 1 : 0 }} transition={{ duration: 0.8 }}>
        {STARS.map((s, i) => (
          <circle key={i} cx={s.x * stage.w} cy={s.y * stage.h} r={s.s} fill="#dfe4ff" opacity={s.o} />
        ))}
      </motion.g>
      <circle
        cx={cx}
        cy={cy}
        r={base * 0.22}
        fill={night ? 'rgba(120,132,210,0.06)' : 'rgba(240,220,200,0.05)'}
        stroke={line}
        strokeOpacity={0.22}
        strokeWidth={1}
      />
      {rings.map((k, i) => (
        <circle
          key={k}
          cx={cx}
          cy={cy}
          r={base * k}
          fill="none"
          stroke={line}
          strokeOpacity={0.13 - i * 0.015}
          strokeWidth={i === 2 ? 1.2 : 0.8}
          strokeDasharray={i === 1 ? '1 7' : i === 3 ? '60 14 4 14' : undefined}
        />
      ))}
      {Array.from({ length: 72 }, (_, i) => {
        const a = (i * 5 * Math.PI) / 180;
        const r0 = base * 0.52;
        const r1 = r0 + (i % 6 === 0 ? 9 : 4);
        return (
          <line
            key={i}
            x1={cx + r0 * Math.cos(a)}
            y1={cy + r0 * Math.sin(a)}
            x2={cx + r1 * Math.cos(a)}
            y2={cy + r1 * Math.sin(a)}
            stroke={line}
            strokeOpacity={i % 6 === 0 ? 0.24 : 0.12}
            strokeWidth={0.8}
          />
        );
      })}
    </svg>
  );
}

// ------------------------------------------------------------------ 弧线

/** 带符号的弯曲级别（车道），按优先顺序：先占开阔一侧，再试另一侧，最外的车道绕得最远。 */
export const LANES = [1, 2.3, -0.7, 3.4, -1.6, 4.5] as const;

export interface LaneDraft {
  readonly a: string;
  readonly b: string;
}

/**
 * 席位间连线（调换弧、投票箭头、瞄准光束）的车道分配：同一对席位之间每条线取第一条「未被占用、
 * 且不穿过其他席位 / 封印」的车道；都穿过时取穿过最少的。curveFor(lane) 生成候选曲线，hits 统计穿过数。
 */
export function assignLanes<D extends LaneDraft>(
  drafts: readonly D[],
  curveFor: (d: D, lane: number) => Curve | null,
  hits: (curve: Curve, d: D) => number,
): { draft: D; curve: Curve; lane: number }[] {
  const taken = new Map<string, Set<number>>();
  const out: { draft: D; curve: Curve; lane: number }[] = [];
  for (const d of drafts) {
    const key = [d.a, d.b].sort().join();
    const used = taken.get(key) ?? new Set<number>();
    taken.set(key, used);
    let best: { lane: number; curve: Curve; hit: number } | null = null;
    for (let lane = 0; lane < LANES.length; lane++) {
      if (used.has(lane)) continue;
      const curve = curveFor(d, lane);
      if (!curve) break;
      const hit = hits(curve, d);
      if (!best || hit < best.hit) best = { lane, curve, hit };
      if (hit === 0) break;
    }
    if (!best) continue;
    used.add(best.lane);
    out.push({ draft: d, curve: best.curve, lane: best.lane });
  }
  return out;
}

function useArcs(props: CouncilStageProps, boxes: Record<string, Box>): ArcSpec[] {
  const { seats, reveal, knowledge, aim, myVote, stage, wolfAllySeats } = props;
  return useMemo(() => {
    const stageBox = boxes.stage;
    if (!stageBox || !boxes.dais) return [];
    const center: Pt = { x: stageBox.x, y: stageBox.y };
    const node = (s: SeatId) => boxes[`node-${s}`];
    const out: ArcSpec[] = [];
    const meSeat = seats.find((s) => s.isMe);
    const meColor = meSeat?.color ?? '#e2a73e';
    const colorOf = (pid: string) => seats.find((s) => s.playerId === pid)?.color ?? '#e6c27a';
    const nameOf = (pid: string) => seats.find((s) => s.playerId === pid)?.name ?? '';

    const bounds = { w: stageBox.w, h: stageBox.h, margin: 10 };
    /** 同一排的两个席位弯向台心（中间是空地），其余弯离台心（绕开中央封印）。 */
    const sideFor = (A: Pt, B: Pt) => (isFlat(A, B) ? 'in' : 'out') as 'in' | 'out';
    /** 弯曲量按舞台宽度定：窄屏上弧线不会全挤到边缘。 */
    const unitOffset = Math.max(30, Math.min(100, stageBox.w * 0.085));
    const round = (b: Box) => ({ w: b.w, h: b.h, round: true });

    const blockers = Object.entries(boxes)
      .filter(([k]) => k.startsWith('node-') || k.startsWith('cap-'))
      .map(([k, b]) => ({ slot: k.slice(k.indexOf('-') + 1), x: b.x, y: b.y, r: Math.max(b.w, b.h) / 2 + 8 }));

    type Draft = Omit<ArcSpec, 'curve'> & { a: SeatId; b: SeatId };
    const drafts: Draft[] = [];

    if (reveal) {
      reveal.swaps.forEach((s, i) => {
        drafts.push({
          id: `swap-${i}`,
          a: s.a,
          b: s.b,
          color: '#e6c27a',
          dashed: true,
          width: 2.2,
          arrows: 'both',
          related: [s.a, s.b, ...seats.filter((x) => x.playerId === s.byPlayerId).map((x) => x.seatId)],
          hoverable: true,
          chip: <SwapChip role={s.byRole} order={s.order} byName={nameOf(s.byPlayerId)} byColor={colorOf(s.byPlayerId)} />,
        });
      });
      for (const v of seats) {
        const t = reveal.votes[v.seatId];
        if (t) drafts.push({ id: `vote-${v.seatId}`, a: v.seatId, b: t, color: v.color, dashed: false, width: 2.6, arrows: 'end', related: [v.seatId, t], hoverable: true });
      }
    } else if (meSeat) {
      for (const k of knowledge) {
        if (k.kind === 'ROBBER_SWAP' && k.swappedSeats) {
          const target = k.swappedSeats[1];
          drafts.push({
            id: 'my-rob',
            a: meSeat.seatId,
            b: target,
            color: meColor,
            dashed: true,
            width: 2.2,
            arrows: 'both',
            related: [meSeat.seatId, target],
            chip: <SwapChip role="ROBBER" byName={meSeat.name} byColor={meColor} />,
          });
        }
        if (k.kind === 'TROUBLEMAKER_SWAP' && k.swappedSeats) {
          const [a, b] = k.swappedSeats;
          drafts.push({
            id: 'my-trouble',
            a,
            b,
            color: meColor,
            dashed: true,
            width: 2.2,
            arrows: 'both',
            related: [a, b],
            chip: <SwapChip role="TROUBLEMAKER" byName={meSeat.name} byColor={meColor} />,
          });
        }
      }
      for (const ally of wolfAllySeats) {
        const A = node(meSeat.seatId);
        const B = node(ally);
        if (A && B)
          out.push({
            id: `ally-${ally}`,
            curve: arc(A, B, { offset: unitOffset * 1.5, side: sideFor(A, B), center, shapeA: round(A), shapeB: round(B), pad: 10, bounds }),
            color: WOLF,
            dashed: true,
            width: 2,
            arrows: 'none',
            related: [meSeat.seatId, ally],
          });
      }
      const target = myVote ?? aim;
      if (stage === 'vote' && target)
        drafts.push({
          id: `aim-${target}`,
          a: meSeat.seatId,
          b: target,
          color: meColor,
          dashed: !myVote,
          width: 3,
          arrows: 'end',
          related: [meSeat.seatId, target],
          flow: !myVote,
        });
    }

    const placed = assignLanes(
      drafts,
      (d, lane) => {
        const A = node(d.a);
        const B = node(d.b);
        if (!A || !B) return null;
        // 同一排两席之间只有封印那么宽的空地，弯得浅一些
        const flatScale = isFlat(A, B) ? 0.55 : 1;
        return arc(A, B, {
          offset: unitOffset * flatScale * (LANES[lane] ?? 1),
          side: sideFor(A, B),
          center,
          shapeA: round(A),
          shapeB: round(B),
          pad: 10,
          bounds,
        });
      },
      (curve, d) =>
        sample(curve, 32).filter((pt) => blockers.some((o) => o.slot !== d.a && o.slot !== d.b && Math.hypot(pt.x - o.x, pt.y - o.y) < o.r)).length,
    );
    for (const { draft, curve } of placed) {
      const { a: _a, b: _b, ...spec } = draft;
      out.push({ ...spec, curve });
    }
    return out;
  }, [boxes, seats, reveal, knowledge, aim, myVote, stage, wolfAllySeats]);
}

function arrowHead(tip: Pt, from: Pt, size: number) {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const w = size * 0.55;
  return `M ${tip.x} ${tip.y} L ${bx - uy * w} ${by + ux * w} L ${bx + uy * w} ${by - ux * w} Z`;
}

function ArcPath({ spec, faded, onHover }: { spec: ArcSpec; faded: boolean; onHover: (on: boolean) => void }) {
  const d = pathOf(spec.curve);
  const size = spec.width * 3.6;
  return (
    <motion.g initial={{ opacity: 0 }} animate={{ opacity: faded ? 0.12 : 1 }} transition={{ duration: 0.35 }}>
      <path d={d} stroke="rgba(4,6,14,0.6)" strokeWidth={spec.width + 3} fill="none" strokeLinecap="round" />
      {spec.flow && <path d={d} stroke={spec.color} strokeOpacity={0.25} strokeWidth={spec.width + 7} fill="none" strokeLinecap="round" />}
      {spec.dashed ? (
        <motion.path
          d={d}
          stroke={spec.color}
          strokeWidth={spec.width}
          fill="none"
          strokeLinecap="round"
          strokeDasharray="7 6"
          initial={{ strokeDashoffset: 0 }}
          animate={spec.flow ? { strokeDashoffset: [0, -26] } : { strokeDashoffset: 0 }}
          transition={spec.flow ? { duration: 0.9, repeat: Infinity, ease: 'linear' } : undefined}
        />
      ) : (
        <motion.path
          d={d}
          stroke={spec.color}
          strokeWidth={spec.width}
          fill="none"
          strokeLinecap="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.7, ease: 'easeOut' }}
        />
      )}
      {(spec.arrows === 'end' || spec.arrows === 'both') && <path d={arrowHead(spec.curve.p1, spec.curve.c, size)} fill={spec.color} />}
      {spec.arrows === 'both' && <path d={arrowHead(spec.curve.p0, spec.curve.c, size)} fill={spec.color} />}
      {spec.hoverable && (
        <path
          d={d}
          stroke="transparent"
          strokeWidth={16}
          fill="none"
          style={{ pointerEvents: 'stroke' }}
          onPointerEnter={() => onHover(true)}
          onPointerLeave={() => onHover(false)}
        />
      )}
    </motion.g>
  );
}

function SwapChip({ role, order, byName, byColor }: { role: RoleId; order?: number; byName: string; byColor: string }) {
  return (
    <span
      title={`${byName}以${roleName(role)}身份调换`}
      className="relative flex items-center gap-1 rounded-full bg-base-950/90 py-0.5 pl-0.5 pr-2 text-[11px] font-medium text-ivory-100 shadow-lg ring-1"
      style={{ ['--tw-ring-color' as string]: byColor }}
    >
      <RoleToken role={role} size={22} />
      {order !== undefined && <span className="tabular font-mono text-gold">{order}</span>}
      {roleName(role)}
    </span>
  );
}

/** 两枚身份光球沿星盘弧线对飞交换。 */
function SwapFlight({ a, b, center, onDone }: { a: Box; b: Box; center?: Box; onDone: () => void }) {
  const curve = arc(a, b, { offset: Math.hypot(b.x - a.x, b.y - a.y) * 0.3, side: 'out', center });
  const there = sample(curve, 16);
  const back = [...there].reverse();
  const d = Math.min(a.w, b.w) * 0.5;
  const orb = (pts: Pt[], last: boolean, hue: string) => {
    const first = pts[0] ?? { x: 0, y: 0 };
    return (
      <motion.div
        className="absolute left-0 top-0 rounded-full"
        style={{
          width: d,
          height: d,
          background: `radial-gradient(circle at 38% 32%, #fffaf0, ${hue} 45%, rgba(20,24,48,0.9) 100%)`,
          boxShadow: `0 0 24px 8px ${hue}88, 0 0 0 2px rgba(255,240,210,0.6)`,
        }}
        initial={{ x: first.x - d / 2, y: first.y - d / 2, scale: 0.6 }}
        animate={{ x: pts.map((p) => p.x - d / 2), y: pts.map((p) => p.y - d / 2), scale: [0.6, 1.1, 0.6], opacity: [1, 1, 0] }}
        transition={{ duration: 1, ease: 'easeInOut', opacity: { times: [0, 0.85, 1], duration: 1 } }}
        onAnimationComplete={last ? onDone : undefined}
      />
    );
  };
  return (
    <div className="pointer-events-none absolute inset-0 z-30">
      <svg className="absolute inset-0 h-full w-full overflow-visible" aria-hidden>
        <motion.path
          d={pathOf(curve)}
          fill="none"
          stroke="#e6c27a"
          strokeWidth={1.5}
          strokeDasharray="3 6"
          initial={{ opacity: 0 }}
          animate={{ opacity: [0, 0.8, 0] }}
          transition={{ duration: 1 }}
        />
      </svg>
      {orb(there, false, '#d0ad66')}
      {orb(back, true, '#7f8fe0')}
    </div>
  );
}

// ------------------------------------------------------------------ 准备期：身份池星环

function IdentityPool({ deck }: { deck: readonly RoleId[] }) {
  return (
    <div className="relative size-[200px] md:size-[240px]">
      <div className="absolute inset-[22%] rounded-full border border-dashed border-ivory-200/20" />
      <div className="absolute inset-0 grid place-items-center">
        <div className="flex flex-col items-center leading-none">
          <span className="text-[11px] tracking-[0.2em] text-ivory-200/55">身份池</span>
          <span className="tabular mt-1 font-mono text-[20px] font-semibold text-ivory-50 md:text-[24px]">{deck.length}</span>
        </div>
      </div>
      {deck.map((r, i) => {
        const a = ((i * (360 / Math.max(1, deck.length)) - 90) * Math.PI) / 180;
        return (
          <motion.div
            key={`${r}-${i}`}
            className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1"
            style={{ left: `${50 + 37 * Math.cos(a)}%`, top: `${50 + 37 * Math.sin(a)}%` }}
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 220, damping: 16, delay: 0.1 + i * 0.06 }}
          >
            <RoleToken role={r} size={40} className="md:size-[50px]" />
            <span className="whitespace-nowrap text-[10px] font-medium leading-none text-ivory-200/75 md:text-[11px]">{roleName(r)}</span>
          </motion.div>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ 结算横幅

function ResultBanner({
  reveal,
  me,
  isHost,
  onReturnLobby,
}: {
  reveal: RevealView;
  me: SeatInfo | null;
  isHost: boolean;
  onReturnLobby: () => void;
}) {
  const win = me?.playerId ? reveal.winnerPlayerIds.has(me.playerId) : false;
  return (
    <motion.div
      data-testid="resolution-banner"
      initial={{ y: -40, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ y: -40, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 220, damping: 22, delay: 0.5 }}
      className="glass absolute left-1/2 top-2 z-40 flex w-[calc(100%-16px)] max-w-[480px] -translate-x-1/2 items-center gap-2.5 rounded-2xl py-2 pl-2 pr-2 shadow-[var(--shadow-float)] md:top-3 md:w-auto md:gap-3"
    >
      <span className="grid size-11 shrink-0 place-items-center">
        {reveal.emblem ? <RoleToken role={reveal.emblem} size={42} /> : <X className="size-6 text-ivory-200/60" strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span className="truncate font-serif text-[17px] font-bold tracking-wider text-ivory-50 md:text-[19px]">{reveal.titleZh}</span>
          {me && (
            <span
              className={cn(
                'flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-bold',
                win ? 'bg-gold text-base-950' : 'bg-[#4b545d] text-ivory-100',
              )}
            >
              {win ? <Trophy className="size-3" /> : <X className="size-3" />}
              {win ? '你赢了' : '你输了'}
            </span>
          )}
        </div>
        <div className="truncate text-[12px] text-ivory-200/75 md:text-[13px]">{reveal.reasonZh}</div>
      </div>
      {isHost ? (
        <button
          type="button"
          data-testid="return-lobby-btn"
          onClick={onReturnLobby}
          className="flex h-10 shrink-0 items-center gap-1 rounded-xl bg-gold px-3 text-[13px] font-bold text-base-950 shadow-md transition hover:brightness-110 active:scale-95"
        >
          <RotateCcw className="size-4" strokeWidth={2.5} />
          再来一局
        </button>
      ) : (
        <span className="flex h-10 shrink-0 items-center gap-1 rounded-xl px-2 text-[12px] text-ivory-200/65 ring-1 ring-ivory-200/15">
          <Hourglass className="size-3.5" />
          等房主开局
        </span>
      )}
    </motion.div>
  );
}

