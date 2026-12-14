// 顶栏声音设置：紧凑图标按钮 + 小弹层（法官语音播报 / 游戏音效两个开关、主音量、试听播报）。
// 偏好全平台共用（game-audio），只影响本机播放，不影响语音通话的麦克风与收听。
import * as Popover from '@radix-ui/react-popover';
import { Megaphone, Music2, Play, Volume1, Volume2, VolumeX } from 'lucide-react';
import type { ReactNode } from 'react';
import { getGameAudio, useAudioPrefs } from '../lib/game-audio';
import { cn } from '../lib/utils';

export function AudioSettingsButton() {
  const prefs = useAudioPrefs();
  const audio = getGameAudio();
  const silent = (!prefs.voiceEnabled && !prefs.sfxEnabled) || prefs.volume === 0;
  const Icon = silent ? VolumeX : prefs.volume < 0.4 ? Volume1 : Volume2;
  const percent = Math.round(prefs.volume * 100);

  const preview = () => {
    audio.unlock();
    audio.playCue('ui_confirm');
    audio.speakNarrator('法官语音试听：天黑请闭眼', { interrupt: true, tone: 'night' });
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
          className="glass z-50 flex max-h-[calc(100dvh-72px)] w-[min(300px,calc(100vw-16px))] flex-col gap-2.5 overflow-y-auto rounded-2xl p-3 text-ivory-100 shadow-[var(--shadow-float)] outline-none"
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
            detail={audio.audioAvailable() ? '钟声、心跳倒计时、爆炸与胜利号角等即时合成音效' : '当前浏览器不支持网页音效'}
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
            试听播报
          </button>
          <p className="text-[11px] leading-relaxed text-ivory-200/50">不影响语音通话：麦克风与收听其他玩家的声音不受这里的开关控制。</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function SwitchRow({
  testId,
  icon,
  label,
  detail,
  checked,
  onChange,
}: {
  testId: string;
  icon: ReactNode;
  label: string;
  detail: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      data-testid={testId}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex min-w-0 items-center gap-2.5 rounded-xl bg-base-950/45 px-3 py-2 text-left ring-1 ring-ivory-200/8 transition hover:bg-base-800"
    >
      <span className={cn('grid size-8 shrink-0 place-items-center rounded-full ring-1', checked ? 'bg-gold/15 text-gold ring-gold/40' : 'bg-base-900 text-ivory-200/50 ring-ivory-200/12')}>{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-[13px] font-bold text-ivory-50">{label}</span>
        <span className="text-[11px] leading-snug text-ivory-200/60">{detail}</span>
      </span>
      <span aria-hidden className={cn('relative h-6 w-10 shrink-0 rounded-full transition', checked ? 'bg-gold' : 'bg-ivory-200/15')}>
        <span className={cn('absolute top-0.5 size-5 rounded-full bg-base-950 shadow transition-all', checked ? 'left-[18px]' : 'left-0.5')} />
      </span>
    </button>
  );
}
