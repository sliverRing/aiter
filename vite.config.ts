import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const host = process.env.TAURI_DEV_HOST;

const DEAD_XTERM_REQUEST_MODE_ENUM =
  /let\s+([a-zA-Z0-9_$]+);\([^;]*NOT_RECOGNIZED[^;]*\)\(\1\|\|=\{\}\);/g;

function fixXterm6RequestModeEnum(): Plugin {
  return {
    name: 'fix-xterm6-request-mode-enum',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@xterm/xterm')) return null;
      const patched = code.replace(DEAD_XTERM_REQUEST_MODE_ENUM, '');
      if (patched === code) return null;
      return { code: patched, map: null };
    },
  };
}

export default defineConfig({
  plugins: [fixXterm6RequestModeEnum(), react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  build: {
    target: 'es2021',
    rollupOptions: {
      onwarn(warning, warn) {
        if (warning.message.includes('circular dependency between chunks')) {
          throw new Error(`Rollup circular chunk dependency forbidden: ${warning.message}`);
        }
        warn(warning);
      },
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
});
