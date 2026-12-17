import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@nebulaloom/protocol': resolve(__dirname, 'packages/protocol/src/index.ts'),
      '@nebulaloom/security': resolve(__dirname, 'packages/security/src/index.ts'),
      '@nebulaloom/sdk': resolve(__dirname, 'packages/sdk/src/index.ts'),
      '@nebulaloom/kernel': resolve(__dirname, 'packages/kernel/src/index.ts'),
      '@nebulaloom/harness': resolve(__dirname, 'packages/harness/src/index.ts'),
      '@nebulaloom/hub': resolve(__dirname, 'packages/hub/src/index.ts'),
      '@nebulaloom/cli': resolve(__dirname, 'packages/cli/src/index.ts'),
      '@nebulaloom/server': resolve(__dirname, 'packages/server/src/index.ts'),
      '@nebulaloom/plugin-auth-org': resolve(__dirname, 'plugins/auth-org/src/index.ts'),
      '@nebulaloom/plugin-docs': resolve(__dirname, 'plugins/docs/src/index.ts'),
      '@nebulaloom/plugin-federation': resolve(__dirname, 'plugins/federation/src/index.ts'),
      '@nebulaloom/plugin-im': resolve(__dirname, 'plugins/im/src/index.ts'),
      '@nebulaloom/plugin-integrations': resolve(__dirname, 'plugins/integrations/src/index.ts'),
      '@nebulaloom/plugin-oa-approval': resolve(__dirname, 'plugins/oa-approval/src/index.ts'),
      '@nebulaloom/plugin-rtc-p2p': resolve(__dirname, 'plugins/rtc-p2p/src/index.ts'),
      '@nebulaloom/plugin-rtc-tytalk': resolve(__dirname, 'plugins/rtc-tytalk/src/index.ts'),
      '@nebulaloom/plugin-tasks': resolve(__dirname, 'plugins/tasks/src/index.ts'),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    include: ['packages/**/*.test.ts', 'plugins/**/*.test.ts', 'tests/**/*.test.ts'],
    testTimeout: 30000,
    pool: 'forks',
    poolOptions: {
      forks: {
        maxForks: 4,
      },
    },
  },
});
