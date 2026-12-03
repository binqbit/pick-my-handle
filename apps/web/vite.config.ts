/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.WEB_PORT ?? '5173');
  return {
    plugins: [react()],
    server: { port },
    // dist/.vite/manifest.json lets scripts/check-budgets.mjs find the initial-load JS graph.
    build: { manifest: true },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.{ts,tsx}'],
      setupFiles: ['src/test/setup.ts'],
    },
  };
});
