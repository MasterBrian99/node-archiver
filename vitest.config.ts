import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@abcd/archiver-core/conformance': new URL('./packages/core/src/conformance/index.ts', import.meta.url).pathname,
      '@abcd/archiver-core': new URL('./packages/core/src/index.ts', import.meta.url).pathname,
      '@abcd/archiver-nestjs': new URL('./packages/nestjs/src/index.ts', import.meta.url).pathname,
      '@abcd/archiver-node': new URL('./packages/node/src/index.ts', import.meta.url).pathname,
      '@abcd/archiver-rs': new URL('./packages/rs/src/index.ts', import.meta.url).pathname
    }
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'tests/**/*.test.ts'],
    passWithNoTests: false
  }
});
