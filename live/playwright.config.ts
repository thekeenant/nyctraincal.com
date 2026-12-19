import { defineConfig } from '@playwright/test';

// Phone screenshot tests for /live against a server you run yourself (they
// need the live MTA feed, so CI does not run them). LIVE_URL is the
// server's address, for example http://localhost:3300. See docs/TESTING.md.
// Node's process, declared here rather than adding @types/node for one line.
declare const process: { env: Partial<Record<string, string>> };
const baseURL = process.env.LIVE_URL;
if (!baseURL) throw new Error('Set LIVE_URL to a running server, e.g. http://localhost:3300');

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'e2e/results',
  timeout: 60_000,
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  },
  projects: [
    { name: 'light', use: { colorScheme: 'light' } },
    { name: 'dark', use: { colorScheme: 'dark' } },
  ],
});
