import type { PublicRoomMeta } from '@online/shared';
import type { ReactNode } from 'react';
import type { PlatformClient } from '../net/platform-client';
import type { LiveKitVoice } from '../voice/useLiveKitVoice';

/** 平台壳层传给每个游戏舞台的统一能力。 */
export interface GameStageProps<TSnapshot> {
  readonly snapshot: TSnapshot;
  readonly room: PublicRoomMeta;
  readonly client: PlatformClient;
  readonly voice: LiveKitVoice;
  readonly clockOffsetMs: number;
  /** 有命令尚未收到回执。 */
  readonly busy: boolean;
  /** 共享语音胶囊，由各舞台放进自己的底栏右侧。 */
  readonly footerDock: ReactNode;
}
