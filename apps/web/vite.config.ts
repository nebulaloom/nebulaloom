import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

function resolveBuildVersion(): string {
  const fromEnv = (process.env.NEBULALOOM_RELEASE_VERSION || process.env.VITE_APP_VERSION || '')
    .trim()
    .replace(/^v/i, '');
  if (fromEnv) return fromEnv;
  try {
    const rootPkg = JSON.parse(readFileSync(resolve(__dirname, '../../package.json'), 'utf8')) as {
      version?: string;
    };
    if (rootPkg.version) return rootPkg.version;
  } catch {
    // ignore
  }
  return '0.1.6';
}

function resolveBuildCommit(): string {
  const fromEnv = (process.env.NEBULALOOM_BUILD_COMMIT || process.env.GITHUB_SHA || '').trim();
  if (fromEnv) return fromEnv.slice(0, 7);
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return 'local';
  }
}

const distribution = process.env.NEBULALOOM_ANDROID_DISTRIBUTION || 'direct';
if (!['direct', 'play'].includes(distribution)) throw new Error('Unknown Android distribution');

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'nebulaloom-distribution',
    transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'nebulaloom-distribution', content: distribution } }],
  }],
  define: {
    __NEBULALOOM_PLAY__: JSON.stringify(distribution === 'play'),
    __NEBULALOOM_APP_VERSION__: JSON.stringify(resolveBuildVersion()),
    __NEBULALOOM_BUILD_COMMIT__: JSON.stringify(resolveBuildCommit()),
    __NEBULALOOM_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        ops: resolve(__dirname, 'ops.html'),
      },
      output: {
        manualChunks(id) {
          if (
            id.includes('vite/preload-helper') ||
            id.includes('commonjsHelpers') ||
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          if (!id.includes('node_modules')) return;
          if (id.includes('/node_modules/lucide-react/')) {
            return 'ui-icons';
          }
          if (id.includes('/node_modules/qrcode/')) {
            return 'qrcode-vendor';
          }
          if (
            id.includes('/node_modules/@univerjs/') ||
            id.includes('/node_modules/@wendellhu/') ||
            id.includes('/node_modules/rxjs/')
          ) {
            return 'univer-sheets';
          }
          if (id.includes('/node_modules/katex/')) {
            return 'katex-math';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3100',
      '/ws': {
        target: 'ws://127.0.0.1:3100',
        ws: true,
      },
    },
  },
});
