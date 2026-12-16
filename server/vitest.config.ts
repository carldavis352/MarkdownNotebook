import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.spec.ts'],
    globalSetup: ['test/global-setup.ts'],
    // Many server tests run real git, real files and several sync passes; shared CI runners
    // (Windows above all) can take well over vitest's 5 s default. Tests that check speed
    // use their own bounds (test/timing.ts), so this only stops slow runners failing them.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
