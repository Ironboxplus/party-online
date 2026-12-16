// 顶栏声音设置：紧凑图标按钮 + 小弹层。
// 第一层：法官语音播报 / 游戏音效两个开关、主音量、试听预烘焙剧场法官语音；
// 第二层（端侧扩展）：按需开启本地动态朗读，展示硬件加速方式、下载进度、就绪试听、缓存清理与失败重试。
// 偏好全平台共用（game-audio），只影响本机播放，不影响语音通话的麦克风与收听。
import * as Popover from '@radix-ui/react-popover';
import { AudioLines, Cpu, LoaderCircle, Megaphone, Music2, Play, RotateCcw, Sparkles, Trash2, TriangleAlert, Volume1, Volume2, VolumeX } from 'lucide-react';
import type { ReactNode } from 'react';
import { backendLabelZh, getEdgeTtsRuntime, useEdgeTtsState, type EdgeTtsSnapshot } from '../lib/edge-tts-runtime';
import { getGameAudio, useAudioPrefs, type AudioPrefs } from '../lib/game-audio';
import { cn } from '../lib/utils';
import { AutoMarquee } from './AutoMarquee';

export function AudioSettingsButton() {
  const prefs = useAudioPrefs();
  const edge = useEdgeTtsState();
  const audio = getGameAudio();
  const silent = (!prefs.voiceEnabled && !prefs.sfxEnabled) || prefs.volume === 0;
  const Icon = silent ? VolumeX : prefs.volume < 0.4 ? Volume1 : Volume2;
  const percent = Math.round(prefs.volume * 100);
  const edgePercent = Math.round(Math.min(100, Math.max(0, edge.progress)));
  const edgeReady = edge.status === 'ready';

  const preview = () => {
    audio.unlock();
    audio.playCue('ui_confirm');
    audio.speakNarrator('法官语音试听：天黑请闭眼', { interrupt: true, force: true, tone: 'night', clips: ['preview'] });
  };

  const previewDynamic = () => {
    audio.unlock();
    audio.playCue('ui_confirm');
    audio.speakNarrator('天亮了，昨夜是平安夜，请队长阿飞发言', { interrupt: true, force: true, tone: 'dawn', dynamic: true, clips: ['cw_dawn_peace'] });
  };

  const clearEdgeCache = () => {
    // 先关闭开关：运行时随即终止推理线程，随后由主线程直接删除模型缓存。
    // 若先清理再关闭，清理消息会投递给马上被终止的线程，缓存可能并未真正删除。
    audio.setPrefs({ edgeTtsEnabled: false });
    void getEdgeTtsRuntime().clearCache();
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid="header-audio-btn"
          data-muted={silent ? 'true' : 'false'}
          aria-label={silent ? '声音设置（已静音）' : '声音设置'}
          title="声音设置"
          className={cn(
            'grid size-9 shrink-0 place-items-center rounded-lg ring-1 transition hover:text-ivory-50 data-[state=open]:ring-gold/70',
            silent ? 'text-ivory-200/50 ring-ivory-200/12' : 'text-gold ring-gold/35',
          )}
        >
          <Icon className="size-4" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          data-testid="audio-settings-popover"
          side="bottom"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          onOpenAutoFocus={(e) => e.preventDefault()}
          className="glass z-50 flex max-h-[calc(100dvh-72px)] w-72 max-w-[calc(100vw-24px)] flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-2xl p-3 text-ivory-100 shadow-[var(--shadow-float)] outline-none"
        >
          <div className="flex items-center gap-2">
            <Volume2 className="size-4 text-gold" />
            <span className="text-[14px] font-bold">声音设置</span>
            <span className="ml-auto text-[11px] text-ivory-200/50">仅影响本机</span>
          </div>

          <SwitchRow
            testId="audio-voice-toggle"
            icon={<Megaphone className="size-4" />}
            label="法官语音播报"
            detail={audio.speechAvailable() ? '阶段切换时由法官用中文播报，并显示剧场字幕' : '当前浏览器不支持语音播报，仍会显示剧场字幕'}
            checked={prefs.voiceEnabled}
            onChange={(v) => audio.setPrefs({ voiceEnabled: v })}
          />
          <SwitchRow
            testId="audio-sfx-toggle"
            icon={<Music2 className="size-4" />}
            label="游戏音效"
            detail={audio.audioAvailable() ? '钟声、心跳倒计时、爆炸与胜利号角等剧场质感音效' : '当前浏览器不支持网页音效'}
            checked={prefs.sfxEnabled}
            onChange={(v) => audio.setPrefs({ sfxEnabled: v })}
          />

          <label className="flex flex-col gap-1.5 rounded-xl bg-base-950/45 px-3 py-2 ring-1 ring-ivory-200/8">
            <span className="flex items-center text-[12.5px] font-semibold">
              主音量
              <span className="tabular ml-auto font-mono text-[12px] text-ivory-200/70">{percent}%</span>
            </span>
            <input
              type="range"
              data-testid="audio-volume-slider"
              aria-label="主音量"
              min={0}
              max={100}
              step={5}
              value={percent}
              onChange={(e) => audio.setPrefs({ volume: Number(e.target.value) / 100 })}
              className="h-6 w-full cursor-pointer accent-[#d0ad66]"
            />
          </label>

          <button
            type="button"
            data-testid="audio-preview-btn"
            onClick={preview}
            className="flex h-10 items-center justify-center gap-1.5 rounded-xl bg-gold/15 text-[13px] font-bold text-gold ring-1 ring-gold/40 transition hover:bg-gold/25 active:scale-[0.98]"
          >
            <Play className="size-4" />
            试听法官语音
          </button>

          <section data-testid="audio-edge-section" data-edge-status={edge.status} aria-label="端侧扩展" className="flex flex-col gap-2">
            <div aria-hidden className="flex items-center gap-2 pt-1">
              <span className="h-px flex-1 bg-gradient-to-r from-transparent to-gold/35" />
              <span className="flex items-center gap-1 text-[11px] font-semibold tracking-[0.18em] text-gold/80">
                <Cpu className="size-3.5" />
                端侧扩展
              </span>
              <span className="h-px flex-1 bg-gradient-to-l from-transparent to-gold/35" />
            </div>

            <SwitchRow
              testId="audio-edge-toggle"
              icon={<Sparkles className="size-4" />}
              label="本地动态朗读"
              badge={
                edgeReady ? (
                  <Badge tone="jade">{backendLabelZh(edge.backend)}</Badge>
                ) : edge.capabilities.recommended && !prefs.edgeTtsEnabled ? (
                  <Badge tone="amber">推荐</Badge>
                ) : null
              }
              detail={edgeDetail(edge, prefs)}
              checked={prefs.edgeTtsEnabled}
              disabled={!edge.capabilities.supported}
              onChange={(v) => audio.setPrefs({ edgeTtsEnabled: v })}
            />

            {edge.status === 'loading' && (
              <div data-testid="audio-edge-progress" className="flex flex-col gap-1.5 rounded-xl bg-base-950/45 px-3 py-2 ring-1 ring-ivory-200/8">
                <div
                  role="progressbar"
                  aria-label="本地模型下载进度"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={edgePercent}
                  aria-valuetext={edge.stageZh}
                  className="h-1.5 overflow-hidden rounded-full bg-base-900 ring-1 ring-ivory-200/8"
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-gold via-amber to-speak shadow-[0_0_8px_rgba(208,173,102,0.55)] transition-[width] duration-500 ease-out"
                    style={{ width: `${edgePercent}%` }}
                  />
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-ivory-200/65">
                  <LoaderCircle className="size-3 shrink-0 animate-spin text-gold" />
                  <AutoMarquee className="min-w-0 flex-1">{edge.stageZh}</AutoMarquee>
                  <span className="tabular shrink-0 font-mono text-gold/85">{edgePercent}%</span>
                </div>
              </div>
            )}

            {edgeReady && (
              <div className="grid grid-cols-2 gap-2">
                <SecondaryButton testId="audio-edge-preview-btn" tone="gold" icon={<AudioLines className="size-3.5" />} onClick={previewDynamic}>
                  试听昵称朗读
                </SecondaryButton>
                <SecondaryButton testId="audio-edge-clear-btn" tone="muted" icon={<Trash2 className="size-3.5" />} onClick={clearEdgeCache}>
                  清理缓存
                </SecondaryButton>
              </div>
            )}

            {edge.status === 'error' && (
              <div role="alert" data-testid="audio-edge-error" className="flex items-center gap-2 rounded-xl bg-bad/10 py-1.5 pl-3 pr-1.5 ring-1 ring-bad/30">
                <TriangleAlert className="size-3.5 shrink-0 text-bad" />
                <span className="min-w-0 flex-1 text-[11px] leading-snug text-ivory-100/85">{edge.errorZh ?? '本地语音加载失败'}</span>
                <SecondaryButton
                  testId="audio-edge-retry-btn"
                  tone="danger"
                  icon={<RotateCcw className="size-3.5" />}
                  onClick={() => {
                    if (prefs.voiceEnabled && prefs.edgeTtsEnabled) getEdgeTtsRuntime().start();
                    else audio.setPrefs({ voiceEnabled: true, edgeTtsEnabled: true });
                  }}
                >
                  重试
                </SecondaryButton>
              </div>
            )}
          </section>

          <p className="text-[11px] leading-relaxed text-ivory-200/50">不影响语音通话：麦克风与收听其他玩家的声音不受这里的开关控制。</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 本地动态朗读开关下方的一句话说明：先看运行时真实状态，再按设备能力给出默认建议。 */
function edgeDetail(edge: EdgeTtsSnapshot, prefs: AudioPrefs): string {
  const caps = edge.capabilities;
  if (!caps.supported) return '当前浏览器不支持本地推理，继续使用内置剧场语音。';
  if (edge.status === 'error') return '已自动回退内置剧场语音，不影响游戏进行。';
  if (prefs.edgeTtsEnabled && !prefs.voiceEnabled) return '需先开启上方法官语音播报才会发声。';
  if (edge.status === 'loading') return '下载期间仍使用内置剧场语音，不影响游戏进行。';
  if (edge.status === 'ready') return '动态播报将离线念出玩家昵称与票数。';
  if (prefs.edgeTtsEnabled) return '已开启，首次互动后自动加载本地模型。';
  if (caps.mobile) return '默认内置剧场语音秒开；手机端不建议额外下载。';
  if (caps.webnn || caps.webgpu) return '默认内置剧场语音秒开；开启后可离线念出玩家昵称（首次下载约 120 兆，永久缓存）。';
  return '默认内置剧场语音秒开；本机仅支持通用兼容加速，朗读较慢（首次下载约 120 兆，永久缓存）。';
}

function SwitchRow({
  testId,
  icon,
  label,
  badge,
  detail,
  checked,
  disabled = false,
  onChange,
}: {
  testId: string;
  icon: ReactNode;
  label: string;
  badge?: ReactNode;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex min-w-0 items-center gap-2.5 rounded-xl bg-base-950/45 px-3 py-2 text-left ring-1 ring-ivory-200/8 transition enabled:hover:bg-base-800 disabled:opacity-55"
    >
      <span className={cn('grid size-8 shrink-0 place-items-center rounded-full ring-1', checked ? 'bg-gold/15 text-gold ring-gold/40' : 'bg-base-900 text-ivory-200/50 ring-ivory-200/12')}>{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] font-bold text-ivory-50">
          {label}
          {badge}
        </span>
        <span className="text-[11px] leading-snug text-ivory-200/60">{detail}</span>
      </span>
      <span aria-hidden className={cn('relative h-6 w-10 shrink-0 rounded-full transition', checked ? 'bg-gold' : 'bg-ivory-200/15')}>
        <span className={cn('absolute top-0.5 size-5 rounded-full bg-base-950 shadow transition-all', checked ? 'left-[18px]' : 'left-0.5')} />
      </span>
    </button>
  );
}

function Badge({ tone, children }: { tone: 'amber' | 'jade'; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center rounded-full px-1.5 text-[10px] font-bold leading-none tracking-wide ring-1',
        tone === 'amber' ? 'bg-amber/15 text-amber ring-amber/45' : 'bg-speak/12 text-speak ring-speak/40',
      )}
    >
      {children}
    </span>
  );
}

function SecondaryButton({
  testId,
  tone,
  icon,
  onClick,
  children,
}: {
  testId: string;
  tone: 'gold' | 'muted' | 'danger';
  icon: ReactNode;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      onClick={onClick}
      className={cn(
        'flex h-9 min-w-0 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[12px] font-bold ring-1 transition active:scale-[0.97]',
        tone === 'gold' && 'bg-gold/12 text-gold ring-gold/35 hover:bg-gold/22',
        tone === 'muted' && 'bg-base-900 text-ivory-200/75 ring-ivory-200/12 hover:bg-base-800 hover:text-ivory-50',
        tone === 'danger' && 'bg-bad/15 text-bad ring-bad/40 hover:bg-bad/25',
      )}
    >
      {icon}
      <AutoMarquee>{children}</AutoMarquee>
    </button>
  );
}
