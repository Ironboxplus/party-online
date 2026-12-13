/**
 * 平台壳层的极简路由：只有「主界面（大厅 / 房间）」与「/webrtc 全局实时监控」两个视图。
 * 通过 history.pushState 切换并监听 popstate，浏览器前进 / 后退可用；查询串（如邀请房间码）原样保留。
 */
import { useCallback, useEffect, useState } from 'react';

export const WEBRTC_PATH = '/webrtc';

export type AppRoute = 'main' | 'webrtc';

export function routeOfPath(pathname: string): AppRoute {
  return pathname.replace(/\/+$/, '') === WEBRTC_PATH ? 'webrtc' : 'main';
}

export function useAppRoute(): readonly [AppRoute, (next: AppRoute) => void] {
  const [route, setRoute] = useState<AppRoute>(() => routeOfPath(window.location.pathname));

  useEffect(() => {
    const onPop = () => setRoute(routeOfPath(window.location.pathname));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    if (routeOfPath(window.location.pathname) === next) return;
    const path = next === 'webrtc' ? WEBRTC_PATH : '/';
    window.history.pushState(null, '', `${path}${window.location.search}`);
    setRoute(next);
  }, []);

  return [route, navigate] as const;
}
