import { defineConfig, devices } from '@playwright/test';

const port = process.env.PORT ?? 4173;

export default defineConfig({
  testMatch: '*.spec.js',
  timeout: 60_000,
  workers: 1, // a search uses every core
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: { baseURL: `http://localhost:${port}/squawkbox/` },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: { command: 'node serve.js', url: `http://localhost:${port}/squawkbox/`, reuseExistingServer: false },
});
