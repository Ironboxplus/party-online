/**
 * 切换语音线路：即时生效，并给出可撤销的轻提示（语音诊断弹出层与实时监控台共用）。
 */
import { CONNECTION_ROUTE_LABELS_ZH, type ConnectionRoute } from '@online/webrtc';
import type { LiveKitVoice } from '../voice/useLiveKitVoice';
import { useToast } from './Toast';

export function useRouteSwitch(voice: LiveKitVoice): (r: ConnectionRoute) => void {
  const say = useToast();
  return (r: ConnectionRoute) => {
    if (r === voice.route) return;
    const prev = voice.changeRoute(r);
    say({
      text: `语音线路：${CONNECTION_ROUTE_LABELS_ZH[r]}`,
      undo: () => voice.changeRoute(prev),
    });
  };
}
