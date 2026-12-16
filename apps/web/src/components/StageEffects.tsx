// 全局电影级舞台特效（全部 pointer-events: none + 不可选中，绝不拦截任何点击或延迟交互）：
// - StageEffectsLayer：房间舞台区唯一的特效叠加层，订阅 stage-fx 总线与法官字幕，
//   内含 CinematicBanner（剧场转场幕布）、NarratorSubtitle（法官字幕）、ScreenImpactFlash（冲击闪光 + 轻微屏震）、
//   VictoryConfetti（礼花）与浮字；
// - AmbientParticles：星盘舞台的环境微粒（夜晚星尘 / 血月余烬 / 白天光斑），由 AstrolabeBackdrop 挂载。
// 动效全部是 CSS 关键帧或一次性 Canvas（礼花），减少动态偏好下不屏震、不放礼花、微粒静止。
import { Crown, Moon, Scale, Sparkles, Sun, Swords } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { getGameAudio, type NarrationLine } from '../lib/game-audio';
import { subscribeStageFx, type BannerSpec, type ConfettiLevel, type ImpactSpec, type PopSpec } from '../lib/stage-fx';
import { cn } from '../lib/utils';

/** 幕布停留时长（与 index.css 中 fx-banner-life 一致）。 */
const BANNER_MS = 1900;
/** 字幕停留时长（与 index.css 中 fx-subtitle-life 一致）。 */
const SUBTITLE_MS = 2800;
const IMPACT_MS = 420;
const POP_MS = 1000;
const CONFETTI_MS = 2800;
/** 同时排队等待的幕布上限：多余的旧幕布直接丢弃，避免慢放一串过时转场。 */
const BANNER_QUEUE_MAX = 2;

export function prefersReducedMotion(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ 叠加层

interface Keyed<T> {
  readonly id: number;
  readonly spec: T;
}

export function StageEffectsLayer() {
  const layerRef = useRef<HTMLDivElement>(null);
  const [banner, setBanner] = useState<Keyed<BannerSpec> | null>(null);
  const bannerQueue = useRef<Keyed<BannerSpec>[]>([]);
  const bannerBusy = useRef(false);
  const [impact, setImpact] = useState<Keyed<ImpactSpec> | null>(null);
  const [confetti, setConfetti] = useState<Keyed<ConfettiLevel> | null>(null);
  const [pop, setPop] = useState<Keyed<PopSpec> | null>(null);

  useEffect(
    () =>
      subscribeStageFx((e) => {
        switch (e.kind) {
          case 'banner': {
            const item = { id: e.id, spec: e.banner };
            if (bannerBusy.current) {
              bannerQueue.current.push(item);
              if (bannerQueue.current.length > BANNER_QUEUE_MAX) bannerQueue.current.shift();
            } else {
              bannerBusy.current = true;
              setBanner(item);
            }
            return;
          }
          case 'impact':
            setImpact({ id: e.id, spec: e.impact });
            if (e.impact.shake) shake(layerRef.current?.parentElement ?? null);
            return;
          case 'confetti':
            setConfetti({ id: e.id, spec: e.level });
            return;
          case 'pop':
            setPop({ id: e.id, spec: e.pop });
            return;
        }
      }),
    [],
  );

  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => {
      const next = bannerQueue.current.shift() ?? null;
      bannerBusy.current = next !== null;
      setBanner(next);
    }, BANNER_MS);
    return () => clearTimeout(t);
  }, [banner]);

  useEffect(() => {
    if (!impact) return;
    const t = setTimeout(() => setImpact(null), IMPACT_MS);
    return () => clearTimeout(t);
  }, [impact]);

  useEffect(() => {
    if (!pop) return;
    const t = setTimeout(() => setPop(null), POP_MS);
    return () => clearTimeout(t);
  }, [pop]);

  return (
    <div ref={layerRef} className="fx-layer pointer-events-none absolute inset-0 z-40 select-none overflow-hidden">
      {impact && <ScreenImpactFlash key={impact.id} impact={impact.spec} />}
      {banner && <CinematicBanner key={banner.id} banner={banner.spec} />}
      {confetti && <VictoryConfetti key={confetti.id} level={confetti.spec} onDone={() => setConfetti(null)} />}
      {pop && <PopText key={pop.id} pop={pop.spec} />}
      <NarratorSubtitle />
    </div>
  );
}

/** 180ms 柔和屏震：对舞台容器做一次性 Web Animations 位移，不改 React 管理的类名，也不影响布局。 */
function shake(el: HTMLElement | null) {
  if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
  try {
    el.animate(
      [
        { transform: 'translate3d(0,0,0)' },
        { transform: 'translate3d(-4px,2px,0)' },
        { transform: 'translate3d(4px,-2px,0)' },
        { transform: 'translate3d(-3px,-1px,0)' },
        { transform: 'translate3d(2px,1px,0)' },
        { transform: 'translate3d(0,0,0)' },
      ],
      { duration: 180, easing: 'ease-out' },
    );
  } catch {
    /* 不支持的环境直接跳过 */
  }
}

// ------------------------------------------------------------------ 剧场转场幕布

const THEME_GLYPH: Record<BannerSpec['theme'], ReactNode> = {
  night: <Moon className="size-full" strokeWidth={1.6} />,
  dawn: <Sun className="size-full" strokeWidth={1.6} />,
  vote: <Scale className="size-full" strokeWidth={1.6} />,
  danger: <Swords className="size-full" strokeWidth={1.6} />,
  quest_ok: <Sparkles className="size-full" strokeWidth={1.6} />,
  victory: <Crown className="size-full" strokeWidth={1.6} />,
};

export function CinematicBanner({ banner }: { banner: BannerSpec }) {
  const long = banner.title.length > 7;
  return (
    <div data-testid="cinematic-banner" data-theme={banner.theme} aria-hidden className={cn('fx-banner', `fx-banner--${banner.theme}`)}>
      <span className="fx-banner__veil" />
      <span className="fx-banner__halo" />
      {(banner.theme === 'dawn' || banner.theme === 'victory' || banner.theme === 'quest_ok') && <span className="fx-banner__sweep" />}
      {banner.theme === 'danger' && <span className="fx-banner__slash" />}
      {banner.theme === 'night' && <BannerStardust />}
      <div className="fx-banner__body">
        <span className="fx-banner__glyph">{THEME_GLYPH[banner.theme]}</span>
        <div className={cn('fx-banner__title', long && 'fx-banner__title--long')}>{banner.title}</div>
        {banner.subtitle && <div className="fx-banner__subtitle">{banner.subtitle}</div>}
      </div>
    </div>
  );
}

const DUST = Array.from({ length: 14 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 91.7 + n * 47.3) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(1) * 100, y: 30 + r(2) * 40, d: r(3) * 0.6, s: 1.5 + r(4) * 2 };
});

function BannerStardust() {
  return (
    <>
      {DUST.map((p, i) => (
        <span key={i} className="fx-banner__dust" style={{ left: `${p.x}%`, top: `${p.y}%`, width: p.s, height: p.s, animationDelay: `${p.d}s` }} />
      ))}
    </>
  );
}

// ------------------------------------------------------------------ 法官字幕

/** 法官字幕：跟随 speakNarrator 同步出现，2.8 秒后淡出；最多同时显示最近两句。 */
export function NarratorSubtitle() {
  const [lines, setLines] = useState<readonly NarrationLine[]>([]);
  useEffect(() => getGameAudio().subscribeNarration((line) => setLines((prev) => [...prev.slice(-1), line])), []);
  const drop = (id: number) => setLines((prev) => prev.filter((l) => l.id !== id));
  // 播报区常驻（读屏软件才能播报后续插入的台词），只有有字幕时才带测试标识
  return (
    <div data-testid={lines.length > 0 ? 'narrator-subtitle' : undefined} role="status" aria-live="polite" className="fx-subtitle-stack">
      {lines.map((l, i) => (
        <SubtitleLine key={l.id} line={l} latest={i === lines.length - 1} onDone={drop} />
      ))}
    </div>
  );
}

function SubtitleLine({ line, latest, onDone }: { line: NarrationLine; latest: boolean; onDone: (id: number) => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    // 按字数自适应停留时长（2.8s ~ 6.5s），避免长句语音未播完字幕先消失
    const stayMs = Math.min(6500, Math.max(SUBTITLE_MS, 1800 + line.text.length * 180));
    const t = setTimeout(() => done.current(line.id), stayMs);
    return () => clearTimeout(t);
  }, [line.id, line.text.length]);
  return (
    <div className={cn('fx-subtitle', `fx-subtitle--${line.tone}`, !latest && 'fx-subtitle--old')}>
      <span className="fx-subtitle__badge">法官</span>
      <span className="fx-subtitle__text">「{line.text}」</span>
    </div>
  );
}

// ------------------------------------------------------------------ 冲击闪光 / 浮字

export function ScreenImpactFlash({ impact }: { impact: ImpactSpec }) {
  return <div data-testid="screen-impact-flash" data-tone={impact.tone} aria-hidden className={cn('fx-impact', `fx-impact--${impact.tone}`)} />;
}

function PopText({ pop }: { pop: PopSpec }) {
  return (
    <div aria-hidden className={cn('fx-pop', `fx-pop--${pop.tone}`)}>
      {pop.text}
    </div>
  );
}

// ------------------------------------------------------------------ 礼花

const CONFETTI_COLORS = ['#d0ad66', '#e2a73e', '#f6f4ef', '#8ea6e6', '#3ddc97', '#e06a55', '#f0a35e'];

interface Piece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  rot: number;
  vr: number;
  w: number;
  h: number;
  color: string;
  round: boolean;
}

/** 一次性 Canvas 礼花：两侧礼炮向上喷射 + 顶部飘落，约 2.8 秒后自动卸载。 */
export function VictoryConfetti({ level, onDone }: { level: ConfettiLevel; onDone: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const canvas = ref.current;
    const finish = () => done.current();
    if (!canvas || prefersReducedMotion()) {
      const t = setTimeout(finish, 0);
      return () => clearTimeout(t);
    }
    let g: CanvasRenderingContext2D | null = null;
    try {
      g = canvas.getContext('2d');
    } catch {
      g = null;
    }
    const rect = canvas.getBoundingClientRect();
    if (!g || rect.width <= 0 || rect.height <= 0) {
      const t = setTimeout(finish, 0);
      return () => clearTimeout(t);
    }
    const ctx2d = g;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = rect.width;
    const H = rect.height;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx2d.scale(dpr, dpr);

    const total = level === 'full' ? 120 : 54;
    const pieces: Piece[] = [];
    for (let i = 0; i < total; i++) {
      const fromLeft = i % 3 === 0;
      const fromRight = i % 3 === 1;
      const color = CONFETTI_COLORS[i % CONFETTI_COLORS.length] ?? '#d0ad66';
      const base = { rot: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, w: 5 + Math.random() * 5, h: 7 + Math.random() * 7, color, round: i % 5 === 0 };
      if (fromLeft || fromRight) {
        const speed = 9 + Math.random() * 7;
        const angle = (fromLeft ? -1 : 1) * (0.25 + Math.random() * 0.4) - Math.PI / 2;
        pieces.push({ ...base, x: fromLeft ? W * 0.05 : W * 0.95, y: H * 0.98, vx: Math.cos(angle) * speed * (W / 800 + 0.5), vy: Math.sin(angle) * speed });
      } else {
        pieces.push({ ...base, x: Math.random() * W, y: -10 - Math.random() * H * 0.3, vx: (Math.random() - 0.5) * 2, vy: 1 + Math.random() * 2 });
      }
    }

    let raf = 0;
    const start = performance.now();
    let last = start;
    const frame = (now: number) => {
      const elapsed = now - start;
      const dt = Math.min(2.5, (now - last) / 16.67);
      last = now;
      ctx2d.clearRect(0, 0, W, H);
      const alpha = elapsed > CONFETTI_MS - 700 ? Math.max(0, (CONFETTI_MS - elapsed) / 700) : 1;
      ctx2d.globalAlpha = alpha;
      for (const p of pieces) {
        p.vy += 0.22 * dt;
        p.vx *= Math.pow(0.985, dt);
        p.vy = Math.min(p.vy, 5.5);
        p.x += p.vx * dt + Math.sin((elapsed + p.w * 100) / 260) * 0.6;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        if (p.y > H + 20) continue;
        ctx2d.save();
        ctx2d.translate(p.x, p.y);
        ctx2d.rotate(p.rot);
        ctx2d.fillStyle = p.color;
        if (p.round) {
          ctx2d.beginPath();
          ctx2d.arc(0, 0, p.w / 2, 0, Math.PI * 2);
          ctx2d.fill();
        } else {
          ctx2d.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.rot * 1.7)) + 1);
        }
        ctx2d.restore();
      }
      if (elapsed < CONFETTI_MS) raf = requestAnimationFrame(frame);
      else finish();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [level]);
  return <canvas ref={ref} data-testid="victory-confetti" aria-hidden className="absolute inset-0 size-full" />;
}

// ------------------------------------------------------------------ 环境微粒

export type AmbienceMode = 'night' | 'blood' | 'day';

/** 固定的伪随机微粒，避免每次渲染跳动。 */
const MOTES = Array.from({ length: 22 }, (_, i) => {
  const r = (n: number) => {
    const x = Math.sin(i * 12.9898 + n * 78.233) * 43758.5453;
    return x - Math.floor(x);
  };
  return { x: r(1) * 100, y: r(2) * 100, size: r(3), speed: r(4), phase: r(5), drift: r(6) * 2 - 1 };
});

const AMBIENCE: Record<AmbienceMode, { readonly count: number; readonly size: [number, number]; readonly dur: [number, number] }> = {
  night: { count: 20, size: [1.5, 3.2], dur: [14, 24] },
  blood: { count: 18, size: [2, 4.5], dur: [9, 16] },
  day: { count: 12, size: [18, 46], dur: [6, 11] },
};

/** 轻量 CSS 环境微粒（不到二十个合成层动画，几乎不占 CPU）；减少动态偏好下静止。 */
export function AmbientParticles({ mode }: { mode: AmbienceMode }) {
  const cfg = AMBIENCE[mode];
  return (
    <div aria-hidden data-ambience={mode} className={cn('fx-ambient pointer-events-none absolute inset-0 select-none overflow-hidden', `fx-ambient--${mode}`)}>
      {MOTES.slice(0, cfg.count).map((p, i) => {
        const size = cfg.size[0] + p.size * (cfg.size[1] - cfg.size[0]);
        const dur = cfg.dur[0] + p.speed * (cfg.dur[1] - cfg.dur[0]);
        const style = {
          left: `${p.x}%`,
          top: `${p.y}%`,
          width: size,
          height: size,
          animationDuration: `${dur}s`,
          animationDelay: `${-p.phase * dur}s`,
          '--fx-dx': `${Math.round(p.drift * 26)}px`,
        } as CSSProperties;
        return <span key={i} className="fx-mote" style={style} />;
      })}
    </div>
  );
}
