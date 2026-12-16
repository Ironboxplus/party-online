// 「同游」综合平台大厅（移植自定稿原型 Lobby.tsx）：深石墨底面上的游戏货架 + 插件拓展条 + 昵称与房间码加入。
// 游戏目录以 GET /api/games 为准；请求返回前先用 @online/shared 的 GAME_CATALOG 渲染，避免空白闪烁。
import * as Dialog from '@radix-ui/react-dialog';
import {
  GAME_CATALOG,
  GAME_INTEGRATION_MODE_LABELS_ZH,
  isPlayableGameId,
  roomCodeSchema,
  type GamePluginMetadata,
  type PlayableGameId,
} from '@online/shared';
import { motion } from 'motion/react';
import { ArrowRight, BookOpen, Clock, Globe, Loader2, Mic, MonitorPlay, Moon, Plug, Plus, Puzzle, Users, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '../lib/utils';
import { fetchGameCatalog } from '../net/api';
import type { WsStatus } from '../net/platform-client';
import { GuideSheetHost } from './GameGuideEntry';
import { AvalonArt, BubbleBattleArt, ClassicWerewolfArt, DrawArt, MegaMinesweeperArt, SpyArt, WerewolfArt } from './GameArt';
import { AudioSettingsButton } from './AudioSettings';
import { AutoMarquee } from './AutoMarquee';
import { Brand, WebrtcMonitorLink, WsStatusBadge } from './PlatformHeader';
import { useToast } from './Toast';

interface TileStyle {
  readonly art: () => ReactNode;
  readonly accent: string;
  readonly voice: { icon: ReactNode; text: string };
}

const TILE_STYLE: Record<PlayableGameId, TileStyle> = {
  'one-night-werewolf': { art: () => <WerewolfArt />, accent: '#8ea6e6', voice: { icon: <Moon className="size-3.5" />, text: '夜晚自动禁言' } },
  'classic-werewolf': { art: () => <ClassicWerewolfArt />, accent: '#e0703f', voice: { icon: <Moon className="size-3.5" />, text: '夜晚禁言 · 亡灵静音' } },
  avalon: { art: () => <AvalonArt />, accent: '#8fb0ea', voice: { icon: <Mic className="size-3.5" />, text: '自由语音' } },
  'bubble-battle': { art: () => <BubbleBattleArt />, accent: '#c084fc', voice: { icon: <Mic className="size-3.5" />, text: '自由语音' } },
  'mega-minesweeper': { art: () => <MegaMinesweeperArt />, accent: '#d0ad66', voice: { icon: <Mic className="size-3.5" />, text: '自由语音' } },
  spyfall: { art: () => <SpyArt />, accent: '#6fe0c8', voice: { icon: <Mic className="size-3.5" />, text: '自由语音' } },
  'draw-guess': { art: () => <DrawArt />, accent: '#f0a35e', voice: { icon: <Mic className="size-3.5" />, text: '自由语音' } },
};

const playersText = (g: GamePluginMetadata) =>
  g.minPlayers === g.maxPlayers ? `${g.minPlayers} 人` : `${g.minPlayers}–${g.maxPlayers} 人`;

export interface LobbyViewProps {
  readonly wsStatus: WsStatus;
  readonly nickname: string;
  readonly onNicknameChange: (v: string) => void;
  readonly initialRoomCode: string;
  readonly pending: 'create' | 'join' | 'reconnect' | null;
  readonly onCreate: (gameId: PlayableGameId) => void;
  readonly onJoin: (roomCode: string) => void;
  /** 打开 /webrtc 全局实时监控。 */
  readonly onOpenWebrtc: () => void;
}

export function LobbyView(props: LobbyViewProps) {
  const say = useToast();
  const [catalog, setCatalog] = useState<readonly GamePluginMetadata[]>(GAME_CATALOG);
  const [nickError, setNickError] = useState(false);
  const [guideFor, setGuideFor] = useState<PlayableGameId | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    fetchGameCatalog(ac.signal).then(
      (games) => {
        if (games.length > 0) setCatalog(games);
      },
      () => {
        if (!ac.signal.aborted) say({ text: '游戏目录加载失败，已显示内置游戏', tone: 'error' });
      },
    );
    return () => ac.abort();
  }, [say]);

  const playable = catalog.filter(
    (g): g is GamePluginMetadata & { id: PlayableGameId } => g.status === 'available' && isPlayableGameId(g.id),
  );
  const planned = catalog.filter((g) => g.status === 'planned');

  const requireNickname = (): boolean => {
    if (props.nickname.trim().length === 0) {
      setNickError(true);
      say({ text: '请先填写昵称', tone: 'error' });
      return false;
    }
    return true;
  };

  return (
    <div className="hall relative h-full overflow-y-auto overflow-x-hidden">
      <div className="relative mx-auto flex max-w-[1060px] flex-col gap-4 px-4 py-4 md:gap-5 md:px-6 md:py-7">
        <div className="flex items-center gap-3">
          <Brand />
          <span className="hidden text-[13px] text-ivory-200/55 sm:inline">好友联机游玩平台</span>
          <div className="flex-1" />
          <AudioSettingsButton />
          <WebrtcMonitorLink onOpen={props.onOpenWebrtc} />
          <WsStatusBadge status={props.wsStatus} />
        </div>

        <NicknameBar
          value={props.nickname}
          error={nickError}
          onChange={(v) => {
            setNickError(false);
            props.onNicknameChange(v);
          }}
        />

        <div className="flex items-baseline gap-2">
          <h1 className="text-[18px] font-bold tracking-wider text-ivory-50 md:text-[20px]">游戏</h1>
          <span className="tabular font-mono text-[12px] text-ivory-200/45">{playable.length}</span>
        </div>
        <div className="grid gap-3 md:grid-cols-2 md:gap-4 xl:grid-cols-4">
          {playable.map((g, i) => (
            <GameTile
              key={g.id}
              game={g}
              index={i}
              busy={props.pending === 'create'}
              onCreate={() => {
                if (requireNickname()) props.onCreate(g.id);
              }}
              onGuide={() => {
                setGuideFor(g.id);
                setGuideOpen(true);
              }}
            />
          ))}
        </div>
        <PluginStrip planned={planned} />
        <JoinBar
          initial={props.initialRoomCode}
          busy={props.pending === 'join'}
          onJoin={(code) => {
            if (requireNickname()) props.onJoin(code);
          }}
        />
      </div>
      <GuideSheetHost gameId={guideFor} open={guideOpen} onOpenChange={setGuideOpen} />
    </div>
  );
}

function NicknameBar({ value, error, onChange }: { value: string; error: boolean; onChange: (v: string) => void }) {
  return (
    <label
      className={cn(
        'flex items-center gap-2 rounded-2xl bg-base-800/80 p-2.5 ring-1 transition md:gap-3 md:p-3',
        error ? 'ring-bad/60' : 'ring-ivory-200/10',
      )}
    >
      <span className="shrink-0 pl-1 text-[13px] font-semibold text-ivory-200/70">昵称</span>
      <input
        data-testid="nickname-input"
        value={value}
        maxLength={16}
        placeholder="1–16 个字，好友会看到"
        autoComplete="nickname"
        onChange={(e) => onChange(e.target.value)}
        className="h-10 min-w-0 flex-1 rounded-lg bg-base-950/80 px-3 text-[15px] text-ivory-50 outline-none ring-1 ring-ivory-200/15 transition placeholder:text-ivory-200/35 focus:ring-2 focus:ring-gold"
      />
    </label>
  );
}

function GameTile({
  game,
  index,
  busy,
  onCreate,
  onGuide,
}: {
  game: GamePluginMetadata & { id: PlayableGameId };
  index: number;
  busy: boolean;
  onCreate: () => void;
  onGuide: () => void;
}) {
  const style = TILE_STYLE[game.id];
  return (
    <motion.article
      initial={{ y: 14, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 190, damping: 22, delay: index * 0.06 }}
      className="group relative flex overflow-hidden rounded-2xl bg-gradient-to-b from-base-700 to-base-800 shadow-[var(--shadow-float)] ring-1 ring-ivory-200/10 transition hover:ring-ivory-200/25 md:flex-col"
    >
      <div className="relative w-[112px] shrink-0 self-stretch md:h-[188px] md:w-auto">
        {style.art()}
        <span className="absolute inset-x-0 bottom-0 hidden h-px md:block" style={{ background: `linear-gradient(90deg, transparent, ${style.accent}88, transparent)` }} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3 md:p-4">
        <div className="flex min-w-0 items-center gap-2">
          <AutoMarquee as="h2" className="text-[17px] font-bold tracking-wide text-ivory-50 md:text-[19px]">{game.name}</AutoMarquee>
          <span
            className="hidden shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ring-1 sm:flex"
            style={{ color: style.accent, ['--tw-ring-color' as string]: `${style.accent}66` }}
          >
            <Globe className="size-3" />
            {GAME_INTEGRATION_MODE_LABELS_ZH[game.integrationMode]}
          </span>
        </div>
        <p className="hidden text-[12px] leading-relaxed text-ivory-200/60 md:block">{game.subtitle}</p>
        <div className="flex flex-wrap gap-1.5 text-[12px] text-ivory-200/75">
          <Meta icon={<Users className="size-3.5" />}>{playersText(game)}</Meta>
          <Meta icon={<Clock className="size-3.5" />}>约 {game.estimatedMinutes} 分钟</Meta>
          <Meta icon={style.voice.icon}>{style.voice.text}</Meta>
        </div>
        <div className="mt-auto flex min-w-0 gap-2">
          <button
            type="button"
            data-testid={`lobby-guide-${game.id}`}
            onClick={onGuide}
            aria-label={`${game.name}玩法教程`}
            className="flex h-10 shrink-0 items-center justify-center gap-1 rounded-xl px-3 text-[13px] font-semibold text-ivory-100 ring-1 ring-ivory-200/20 transition hover:bg-base-950/40 hover:text-ivory-50 active:scale-[0.98]"
          >
            <BookOpen className="size-4" style={{ color: style.accent }} />
            玩法教程
          </button>
          {/* create-game-* 为大厅入口别名；create-room-* 保留给既有端到端用例 */}
          <div data-testid={`create-game-${game.id}`} className="flex min-w-0 flex-1">
            <button
              type="button"
              data-testid={`create-room-${game.id}`}
              onClick={onCreate}
              disabled={busy}
              aria-label={`创建${game.name}房间`}
              className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl bg-ivory-50 text-[14px] font-bold text-base-950 shadow-md transition hover:brightness-105 active:scale-[0.98] disabled:opacity-60"
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" strokeWidth={3} />}
              创建房间
            </button>
          </div>
        </div>
      </div>
    </motion.article>
  );
}

function Meta({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1 rounded-full bg-base-950/60 px-2 py-1 ring-1 ring-ivory-200/8">
      {icon}
      {children}
    </span>
  );
}

/** 插件拓展条：低饱和、明确标「插件拓展」，点开是接入说明。 */
function PluginStrip({ planned }: { planned: readonly GamePluginMetadata[] }) {
  const icon = (g: GamePluginMetadata) =>
    g.integrationMode === 'stream-input' ? <MonitorPlay className="size-3.5" /> : <Plug className="size-3.5" />;
  return (
    <Dialog.Root>
      <section aria-label="插件拓展" className="flex flex-wrap items-center gap-2 rounded-2xl bg-base-900/70 px-3 py-2.5 ring-1 ring-ivory-200/8 md:gap-3 md:px-4">
        <span className="flex shrink-0 items-center gap-1.5 text-[12px] font-semibold text-ivory-200/55">
          <Puzzle className="size-3.5" />
          插件拓展
        </span>
        <span className="hidden h-4 w-px bg-ivory-200/12 md:block" />
        {planned.map((g) => (
          <Dialog.Trigger asChild key={g.id}>
            <button type="button" className="flex h-8 max-w-full items-center gap-1.5 rounded-full bg-base-800 px-3 text-[12px] text-ivory-200/60 ring-1 ring-ivory-200/8 transition hover:text-ivory-50">
              {icon(g)}
              <AutoMarquee>{g.name}</AutoMarquee>
            </button>
          </Dialog.Trigger>
        ))}
        <Dialog.Trigger asChild>
          <button type="button" className="flex h-8 items-center gap-1.5 rounded-full border border-dashed border-ivory-200/25 px-3 text-[12px] text-ivory-200/60 transition hover:text-ivory-50">
            <Plus className="size-3.5" />
            接入新插件
          </button>
        </Dialog.Trigger>
      </section>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/60" />
        <Dialog.Content className="glass fixed left-1/2 top-1/2 z-[71] max-h-[85dvh] w-[min(460px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl p-4 text-ivory-100 shadow-[var(--shadow-float)]">
          <div className="flex items-start justify-between gap-2">
            <Dialog.Title className="text-[16px] font-bold">如何接入新游戏插件</Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" aria-label="关闭" className="grid size-8 place-items-center rounded-lg text-ivory-200/70 hover:text-ivory-50">
                <X className="size-4" />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-[13px] text-ivory-200/70">
            平台负责房间、身份恢复、语音与断线重连，游戏只需实现插件接口。
          </Dialog.Description>
          <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5 text-[13px] leading-relaxed text-ivory-100/90">
            <li>在服务端实现游戏插件：声明游戏信息，处理「游戏命令」，按玩家身份投影私密快照。</li>
            <li>注册到插件注册表，大厅会自动出现新游戏入口，无需修改平台核心协议。</li>
            <li>按阶段下发房间媒体策略（例如夜晚全员禁言），语音胶囊会自动服从。</li>
            <li>在前端新增对应的游戏舞台组件，复用顶栏、语音胶囊与轻提示。</li>
          </ol>
          <div className="mt-3 rounded-xl bg-base-950/60 p-3 text-[12px] text-ivory-200/70 ring-1 ring-ivory-200/8">
            规划中的形态：{planned.length > 0 ? planned.map((g) => `${g.name}（${GAME_INTEGRATION_MODE_LABELS_ZH[g.integrationMode]}）`).join('、') : '暂无'}。
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function JoinBar({ initial, busy, onJoin }: { initial: string; busy: boolean; onJoin: (code: string) => void }) {
  const [code, setCode] = useState(initial);
  const valid = roomCodeSchema.safeParse(code).success;
  const submit = () => {
    if (valid && !busy) onJoin(code.toUpperCase());
  };
  return (
    <div className="flex items-center gap-2 rounded-2xl bg-base-800/80 p-2.5 ring-1 ring-ivory-200/10 md:gap-3 md:p-3">
      <span className="shrink-0 pl-1 text-[13px] font-semibold text-ivory-200/70">房间码</span>
      <input
        data-testid="room-code-input"
        value={code}
        maxLength={4}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        placeholder="4 位"
        aria-label="4 位房间码"
        onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4))}
        onKeyDown={(e) => {
          if (e.key === 'Enter') submit();
        }}
        className="tabular h-10 w-[7.5rem] min-w-0 rounded-lg bg-base-950/80 px-3 text-center font-mono text-[18px] font-semibold tracking-[0.35em] text-ivory-50 outline-none ring-1 ring-ivory-200/15 transition placeholder:text-[13px] placeholder:tracking-normal placeholder:text-ivory-200/35 focus:ring-2 focus:ring-gold"
      />
      <button
        type="button"
        data-testid="join-room-btn"
        disabled={!valid || busy}
        onClick={submit}
        className={cn(
          'ml-auto flex h-10 shrink-0 items-center gap-1 rounded-xl px-4 text-[14px] font-bold transition',
          valid && !busy ? 'bg-ivory-50 text-base-950 hover:brightness-105 active:scale-95' : 'bg-ivory-200/8 text-ivory-200/40',
        )}
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : null}
        加入
        <ArrowRight className="size-4" />
      </button>
    </div>
  );
}
