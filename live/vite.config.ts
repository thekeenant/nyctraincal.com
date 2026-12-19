import { defineConfig } from 'vitest/config';

// Two ES modules in web/build/: live.js, which live.html loads, and
// home-backdrop.js, the calendar page's live map backdrop. Their names stay
// fixed, so the pages need no manifest; the code they share, and the
// backdrop's drawing, which it loads later, go in chunks/ under hashed names.
export default defineConfig({
  build: {
    outDir: '../web/build',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    lib: {
      entry: { live: 'src/main.ts', 'home-backdrop': 'src/backdrop/home-backdrop.ts' },
      formats: ['es'],
      fileName: (_format, name) => `${name}.js`,
    },
    rolldownOptions: { output: { chunkFileNames: 'chunks/[name]-[hash].js' } },
  },
  // The phone tests in e2e/ run under Playwright, not here.
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
