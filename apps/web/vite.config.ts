import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * 「同游」正式前端构建配置。
 * - 开发：/api 与 /ws 同源代理到本机 3001 端口的 @online/server；
 * - 生产：输出 dist/，与 apps/server/src/index.ts 默认静态托管路径 ../../web/dist 对齐。
 */
const BACKEND_HTTP = 'http://127.0.0.1:3001';
const BACKEND_WS = 'ws://127.0.0.1:3001';

function chunkFor(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined;
  if (id.includes('livekit-client') || id.includes('@livekit')) return 'livekit';
  if (id.includes('/motion') || id.includes('framer-motion') || id.includes('motion-dom') || id.includes('motion-utils')) {
    return 'motion';
  }
  return 'vendor';
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    conditions: ['onnxruntime-web-use-extern-wasm'],
  },
  worker: {
    format: 'es',
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: BACKEND_HTTP, changeOrigin: true },
      '/ws': { target: BACKEND_WS, ws: true, changeOrigin: true },
    },
  },
  preview: { host: '127.0.0.1' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // livekit-client 2.26.3 以单个预打包 ESM 文件发布（dist/livekit-client.esm.mjs），
    // 摇树压缩后约 570 KB，属于单一模块，无法再按依赖拆包；其余各包均低于 500 KB。
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks: chunkFor,
      },
    },
  },
});
