// 移植自定稿原型 components/CouncilStage.tsx：月夜议事圆台。
// 3–10 个圆形席位按座位顺序环绕圆台（本人恒在正下方），台心是三个中央席；准备、夜晚查验 / 窃取 / 调换、
// 白天说话环、投票光束、结算真相与因果弧都在同一坐标里，不切页。数据全部来自服务端快照推导出的视图模型。
// 席位坐标由 lib/geometry 的 fitRing 按实测舞台尺寸求得，圆盘直径按人数档位给出，390px 宽也不重叠、不溢出。
import { CENTER_SEAT_IDS, type CenterSeatId, type KnowledgeRecord, type PlayerSeatId, type RoleId, type SeatId } from '@online/shared';
import { AnimatePresence, motion } from 'motion/react';
import { Crosshair, Hourglass, RotateCcw, SlidersHorizontal, TriangleAlert, Trophy, X } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  arc,
  pathOf,
  placeLabel,
  placeRing,
  sample,
  type Box,
  type Curve,
  type Pt,
  type Rect,
  type RingFrame,
  type RingPlace,
} from '../../lib/geometry';
import { useElementSize } from '../../lib/use-element-size';
import { cn } from '../../lib/utils';
import { AstrolabeBackdrop } from '../../components/AstrolabeBackdrop';
import { AutoMarquee } from '../../components/AutoMarquee';
import { RingSeatAnchor } from '../../components/MemberSeat';
import type { SeatVoice } from '../../components/SeatMarks';
import { NamePill, OutcomeMark, RoleCaptionTag, VoteChip, VotePips } from './Marks';
import { MOON, RoleToken, WOLF } from './RoleToken';
import { SealNode } from './SealNode';
import { SeatNode, type NodeTarget, type SeatFace } from './SeatNode';
import {
  CENTER_LABEL,
  captionText,
  isNightStage,
  revealCaption,
  roleName,
  type AllyKind,
  type Flash,
  type Flight,
  type Interaction,
  type RevealView,
  type RoleCaption,
  type SeatInfo,
  type StagePhase,
  type Sticker,
} from './view-model';

export interface CouncilStageProps {
  stage: StagePhase;
  seats: readonly SeatInfo[];
  deck: readonly RoleId[];
  /** 大厅期身份池应有的数量（房间人数 + 3）。 */
  deckTarget: number;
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
  allySeats: readonly { seat: PlayerSeatId; kind: AllyKind }[];
  /** 本人席位下方的中文名签（遮住身份时为 null）。 */
  myCaption: RoleCaption | null;
  reveal: RevealView | null;
  isHost: boolean;
  onSlot: (s: SeatId) => void;
  onToggleCover: () => void;
  onToggleReady: (() => void) | null;
  onOpenRoleConfig: () => void;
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

/** 结算横幅（两行原因 + 上边距）占用的顶部高度。 */
const BANNER_RESERVE = 84;
/** 席位下方中文名签（约 17px 高）与上下间距占用的高度；准备期没有身份，不预留。 */
const CAPTION_RESERVE = 24;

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
    let cancelled = false;
    void document.fonts?.ready.then(() => {
      if (!cancelled) measure();
    });
    return () => {
      cancelled = true;
      ro.disconnect();
    };
  }, [ref, signature]);
  return boxes;
}

// ------------------------------------------------------------------ 排布

interface Layout {
  readonly frame: RingFrame;
  readonly places: readonly RingPlace[];
  readonly sealPx: number;
  readonly poolPx: number;
}

function layoutFor(w: number, h: number, seats: readonly SeatInfo[], result: boolean, captions: boolean): Layout {
  // 名字胶囊 24 + 间距 6；对局中圆盘与名字之间再挂一枚身份名签；结算时下方再挂一条票数标尺，顶部让出结算横幅
  const ring = placeRing(
    w,
    h,
    seats.map((s) => s.slot),
    seats.map((s) => s.isMe),
    { label: (result ? 56 : 30) + (captions ? CAPTION_RESERVE : 0), topReserve: result ? BANNER_RESERVE : 0 },
  );
  const { frame, wide } = ring;
  const n = seats.length;
  const sealBase = n <= 3 ? (wide ? 80 : 62) : n <= 7 ? (wide ? 74 : 52) : wide ? 68 : 46;
  const sealPx = result ? sealBase - (wide ? 8 : 4) : sealBase;
  const inner = Math.min(frame.rx, frame.ry) - ring.size.seat / 2 - 16;
  const poolPx = Math.max(150, Math.min(240, inner * 2));
  return { frame, places: ring.places, sealPx, poolPx };
}

// ------------------------------------------------------------------ 主组件

export function CouncilStage(props: CouncilStageProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Hover>(null);
  const { reveal, stage, seats } = props;
  const night = isNightStage(stage);
  const size = useElementSize(stageRef);
  const captions = stage !== 'ready';
  const layout = useMemo(() => layoutFor(size.w, size.h, seats, Boolean(reveal), captions), [size.w, size.h, seats, reveal, captions]);
  const signature = `${stage}|${props.knowledge.length}|${reveal ? 1 : 0}|${props.myInitialRole}|${size.w}x${size.h}|${seats
    .map((s) => s.playerId ?? '-')
    .join(',')}`;
  const boxes = useAnchors(stageRef, signature);
  const ringCenter = useMemo<Pt>(() => ({ x: layout.frame.cx, y: layout.frame.cy }), [layout.frame.cx, layout.frame.cy]);

  const arcs = useArcs(props, boxes, ringCenter);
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

  /** 弧线小标避开席位、中央席、名字胶囊、中央席名和彼此。 */
  const chipSpots = useMemo(() => {
    const obstacles: Rect[] = Object.entries(boxes)
      .filter(([k]) => k.startsWith('node-') || k.startsWith('cap-') || k.startsWith('pill-') || k.startsWith('tag-'))
      .map(([k, b]) => {
        const grow = k.startsWith('node-') ? 14 : 6;
        return { x: b.x, y: b.y, w: b.w + grow, h: b.h + grow };
      });
    const chipSize = { w: (boxes.stage?.w ?? 800) < 600 ? 88 : 104, h: 28 };
    return arcs
      .filter((a) => a.chip)
      .map((a) => {
        const m = placeLabel(a.curve, chipSize, obstacles);
        obstacles.push({ x: m.x, y: m.y, w: chipSize.w + 6, h: chipSize.h + 4 });
        return { a, m };
      });
  }, [arcs, boxes]);

  const votersOf = (target: SeatId) => (reveal ? seats.filter((s) => reveal.votes[s.seatId] === target).map((s) => s.color) : []);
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

  /** 席位名签：结算写「初始 → 最终 / 未变」，查验瞬间写看到的身份，本人席位写焦点条给出的状态。 */
  const captionOf = (slot: SeatId, f: { role: RoleId } | null, me: boolean): RoleCaption | null => {
    if (reveal) return revealCaption(reveal, slot);
    if (f) return { kind: 'role', role: f.role };
    return me ? props.myCaption : null;
  };

  function seal(c: CenterSeatId) {
    const f = flashOf(c);
    const role = reveal ? reveal.currentRole[c] : f ? f.role : null;
    const caption = captionOf(c, f, false);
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
        caption={caption}
        diameter={layout.sealPx}
        dim={dimOf(c)}
        highlight={hiOf(c)}
        ariaLabel={caption ? `${CENTER_LABEL[c]}：${captionText(caption)}` : `${CENTER_LABEL[c]}，未发身份`}
        onClick={legal.has(c) ? () => props.onSlot(c) : undefined}
        onHover={reveal ? (on) => setHover(on ? { kind: 'slot', slot: c } : null) : undefined}
      />
    );
  }

  function seat(s: SeatInfo, index: number) {
    const place = layout.places[index];
    if (!place) return null;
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
    const caption = captionOf(s.seatId, f, me && !props.covered);
    const pid = s.playerId;
    const diameter = place.diameter;
    return (
      <RingSeatAnchor key={s.seatId} anchorId={s.seatId} x={place.x} y={place.y} diameter={diameter} labelAbove={place.above}>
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
            diameter={diameter}
            ariaLabel={`${me ? '我的席位' : `${s.seatNo} 号${s.name}的席位`}${caption ? `：${captionText(caption)}` : ''}`}
            onClick={onClick}
          />
        </div>
        {caption && <RoleCaptionTag caption={caption} maxWidth={place.labelWidth} anchor={`tag-${s.seatId}`} />}
        <NamePill seat={s} maxWidth={place.labelWidth}>
          {stage === 'discuss' && pid && props.readyToVote.has(pid) && <VoteChip />}
          {reveal && pid && <OutcomeMark win={reveal.winnerPlayerIds.has(pid)} />}
        </NamePill>
        {reveal && <VotePips voters={votersOf(s.seatId)} />}
      </RingSeatAnchor>
    );
  }

  const measured = size.w > 0 && size.h > 0;
  return (
    <div ref={stageRef} className={cn('relative h-full w-full overflow-hidden', night ? 'council-night' : 'council-day')}>
      <AstrolabeBackdrop
        night={night}
        w={size.w}
        h={size.h}
        cx={boxes.dais?.x ?? layout.frame.cx}
        cy={boxes.dais?.y ?? layout.frame.cy}
        frame={measured ? layout.frame : null}
      />

      <svg className="pointer-events-none absolute inset-0 z-[5] h-full w-full overflow-visible">
        {arcs.map((a) => (
          <ArcPath key={a.id} spec={a} faded={Boolean(related && !related.ids.has(a.id))} onHover={(on) => setHover(on ? { kind: 'arc', id: a.id } : null)} />
        ))}
      </svg>

      {measured && (
        <>
          {/* 台心：准备期是身份池星环，其余阶段是三个中央席 */}
          <div data-anchor="dais" className="absolute z-10 -translate-x-1/2 -translate-y-1/2" style={{ left: layout.frame.cx, top: layout.frame.cy }}>
            {stage === 'ready' ? (
              <IdentityPool deck={props.deck} target={props.deckTarget} size={layout.poolPx} isHost={props.isHost} onOpen={props.onOpenRoleConfig} />
            ) : (
              <div className="flex" style={{ gap: Math.round(layout.sealPx * 0.24) }}>
                {CENTER_SEAT_IDS.map(seal)}
              </div>
            )}
          </div>

          {seats.map(seat)}
        </>
      )}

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
          center={ringCenter}
          onDone={props.onFlightDone}
        />
      )}

      <AnimatePresence>
        {reveal && (
          <ResultBanner key="banner" reveal={reveal} me={seats.find((s) => s.isMe) ?? null} isHost={props.isHost} onReturnLobby={props.onReturnLobby} />
        )}
      </AnimatePresence>
    </div>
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
 * 且不穿过其他席位 / 中央席」的车道；都穿过时取穿过最少的。curveFor(lane) 生成候选曲线，hits 统计穿过数。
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

/** 守夜人互认连线的颜色（村民阵营月蓝）。 */
const MASON_LINK = MOON;
/** 猎人连带出局的弧线颜色。 */
const HUNTER_SHOT = '#e0703f';

function useArcs(props: CouncilStageProps, boxes: Record<string, Box>, center: Pt): ArcSpec[] {
  const { seats, reveal, knowledge, aim, myVote, stage, allySeats } = props;
  return useMemo(() => {
    const stageBox = boxes.stage;
    if (!stageBox || !boxes.dais) return [];
    const node = (s: SeatId) => boxes[`node-${s}`];
    const meSeat = seats.find((s) => s.isMe);
    const meColor = meSeat?.color ?? '#e2a73e';
    const colorOf = (pid: string) => seats.find((s) => s.playerId === pid)?.color ?? '#e6c27a';
    const nameOf = (pid: string) => seats.find((s) => s.playerId === pid)?.name ?? '';

    const bounds = { w: stageBox.w, h: stageBox.h, margin: 10 };
    /** 弯曲量按舞台宽度与弦长定：窄屏、相邻席位的弧线不会甩到屏幕边缘。 */
    const unitOffset = Math.max(26, Math.min(90, stageBox.w * 0.075));
    const round = (b: Box) => ({ w: b.w, h: b.h, round: true });

    const blockers = Object.entries(boxes)
      .filter(([k]) => k.startsWith('node-') || k.startsWith('cap-'))
      .map(([k, b]) => ({ slot: k.slice(k.indexOf('-') + 1), x: b.x, y: b.y, r: Math.max(b.w, b.h) / 2 + 6 }));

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
          flow: true,
          chip: <SwapChip role={s.byRole} order={s.order} byName={nameOf(s.byPlayerId)} byColor={colorOf(s.byPlayerId)} />,
        });
      });
      for (const v of seats) {
        const t = reveal.votes[v.seatId];
        if (t) drafts.push({ id: `vote-${v.seatId}`, a: v.seatId, b: t, color: v.color, dashed: false, width: 2.4, arrows: 'end', related: [v.seatId, t], hoverable: true });
      }
      for (const h of reveal.hunterShots) {
        drafts.push({
          id: `hunter-${h.order}`,
          a: h.hunter,
          b: h.target,
          color: HUNTER_SHOT,
          dashed: true,
          width: 2.8,
          arrows: 'end',
          related: [h.hunter, h.target],
          hoverable: true,
          flow: true,
          chip: <HunterChip order={h.order} />,
        });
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
        if (k.kind === 'DRUNK_SWAP' && k.swappedSeats) {
          const [a, b] = k.swappedSeats;
          drafts.push({
            id: 'my-drunk',
            a,
            b,
            color: meColor,
            dashed: true,
            width: 2.2,
            arrows: 'both',
            related: [a, b],
            chip: <SwapChip role="DRUNK" byName={meSeat.name} byColor={meColor} />,
          });
        }
      }
      for (const ally of allySeats) {
        drafts.push({
          id: `ally-${ally.seat}`,
          a: meSeat.seatId,
          b: ally.seat,
          color: ally.kind === 'wolf' ? WOLF : MASON_LINK,
          dashed: true,
          width: 2,
          arrows: 'none',
          related: [meSeat.seatId, ally.seat],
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
        // 环上的弧一律弯向台内；相邻席位弦短，弯得浅一些
        const chord = Math.hypot(B.x - A.x, B.y - A.y);
        const unitBend = Math.max(18, Math.min(unitOffset, chord * 0.32));
        return arc(A, B, {
          offset: unitBend * (LANES[lane] ?? 1),
          side: 'in',
          center,
          shapeA: round(A),
          shapeB: round(B),
          pad: 8,
          bounds,
        });
      },
      (curve, d) =>
        sample(curve, 32).filter((pt) => blockers.some((o) => o.slot !== d.a && o.slot !== d.b && Math.hypot(pt.x - o.x, pt.y - o.y) < o.r)).length,
    );
    return placed.map(({ draft, curve }) => {
      const { a: _a, b: _b, ...spec } = draft;
      return { ...spec, curve };
    });
  }, [boxes, seats, reveal, knowledge, aim, myVote, stage, allySeats, center]);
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
      {spec.flow && <path className="fx-arc-pulse" d={d} stroke={spec.color} strokeOpacity={0.25} strokeWidth={spec.width + 7} fill="none" strokeLinecap="round" />}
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

function HunterChip({ order }: { order: number }) {
  return (
    <span
      title="猎人出局时，他投票的对象随之出局"
      className="relative flex items-center gap-1 rounded-full bg-base-950/90 py-0.5 pl-0.5 pr-2 text-[11px] font-medium text-ivory-100 shadow-lg ring-1 ring-[#e0703f]"
    >
      <RoleToken role="HUNTER" size={22} />
      <Crosshair className="size-3 text-[#e0703f]" strokeWidth={2.6} />
      带走
      {order > 1 && <span className="tabular font-mono text-gold">{order}</span>}
    </span>
  );
}

/** 两枚身份光球沿星盘弧线对飞交换。 */
function SwapFlight({ a, b, center, onDone }: { a: Box; b: Box; center: Pt; onDone: () => void }) {
  const curve = arc(a, b, { offset: Math.hypot(b.x - a.x, b.y - a.y) * 0.3, side: 'in', center });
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

/** 身份池按角色合并计数（同一角色只占一个位置，右上角标数量），13 个身份也排得下。 */
function IdentityPool({
  deck,
  target,
  size,
  isHost,
  onOpen,
}: {
  deck: readonly RoleId[];
  target: number;
  size: number;
  isHost: boolean;
  onOpen: () => void;
}) {
  const groups = useMemo(() => {
    const out: { role: RoleId; count: number }[] = [];
    for (const r of deck) {
      const g = out.find((x) => x.role === r);
      if (g) g.count += 1;
      else out.push({ role: r, count: 1 });
    }
    return out;
  }, [deck]);
  const k = groups.length;
  const token = Math.round(size * (k <= 6 ? 0.2 : k <= 8 ? 0.17 : 0.15));
  const mismatch = deck.length !== target;
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <div className="absolute inset-[24%] rounded-full border border-dashed border-ivory-200/20" />
      <div className="absolute inset-0 grid place-items-center">
        <div className="flex flex-col items-center gap-1 leading-none">
          <span className="text-[10px] tracking-[0.2em] text-ivory-200/55">身份池</span>
          <span className={cn('tabular font-mono text-[18px] font-semibold', mismatch ? 'text-warn' : 'text-ivory-50')}>{deck.length}</span>
          {mismatch && (
            <span className="flex items-center gap-0.5 text-[10px] text-warn">
              <TriangleAlert className="size-3" />需 {target}
            </span>
          )}
          <button
            type="button"
            data-testid="role-config-open"
            onClick={onOpen}
            className="mt-0.5 flex h-6 items-center gap-1 rounded-full bg-base-950/80 px-2 text-[11px] font-semibold text-gold ring-1 ring-gold/45 transition hover:bg-base-800 active:scale-95"
          >
            <SlidersHorizontal className="size-3" />
            {isHost ? '调整' : '查看'}
          </button>
        </div>
      </div>
      {groups.map((g, i) => {
        const a = ((i * (360 / Math.max(1, k)) - 90) * Math.PI) / 180;
        return (
          <motion.div
            key={g.role}
            className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-0.5"
            style={{ left: `${50 + 38 * Math.cos(a)}%`, top: `${50 + 38 * Math.sin(a)}%` }}
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 220, damping: 16, delay: 0.1 + i * 0.05 }}
          >
            <span className="relative">
              <RoleToken role={g.role} size={token} />
              {g.count > 1 && (
                <span className="tabular absolute -right-1.5 -top-1 grid h-[15px] min-w-[15px] place-items-center rounded-full bg-gold px-0.5 font-mono text-[10px] font-bold text-base-950">
                  {g.count}
                </span>
              )}
            </span>
            <span className="whitespace-nowrap text-[10px] font-medium leading-none text-ivory-200/75">{roleName(g.role)}</span>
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
      className="glass absolute left-1/2 top-2 z-40 flex w-[calc(100%-16px)] max-w-[520px] -translate-x-1/2 items-center gap-2.5 rounded-2xl py-2 pl-2 pr-2 shadow-[var(--shadow-float)] md:top-3 md:gap-3"
    >
      <span className="grid size-11 shrink-0 place-items-center">
        {reveal.emblem ? <RoleToken role={reveal.emblem} size={42} /> : <X className="size-6 text-ivory-200/60" strokeWidth={3} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <AutoMarquee className="font-serif text-[17px] font-bold tracking-wider text-ivory-50 md:text-[19px]">{reveal.titleZh}</AutoMarquee>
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
        <div className="line-clamp-2 text-[12px] leading-snug text-ivory-200/75 md:text-[13px]" title={reveal.reasonZh}>
          {reveal.reasonZh}
        </div>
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
