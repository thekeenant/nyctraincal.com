import { defineConfig } from 'vitest/config';

// One ES module at web/build/live.js, which live.html loads. The servers
// embed web/ as is, so the name stays fixed and needs no manifest.
export default defineConfig({
  build: {
    outDir: '../web/build',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: true,
    lib: { entry: 'src/main.ts', formats: ['es'], fileName: () => 'live.js' },
  },
  test: { environment: 'node' },
});
