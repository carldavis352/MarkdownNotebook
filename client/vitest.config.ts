import { defineConfig } from 'vitest/config';

// Unit tests for the framework-free logic. These specs import no Angular, so plain vitest runs them.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
