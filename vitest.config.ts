import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Next.js keeps JSX for its own compiler; transform it for server-rendered unit tests.
  oxc: {
    jsx: { runtime: 'automatic' },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
