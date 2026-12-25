import { defineConfig, devices } from '@playwright/test';

const origin = 'http://127.0.0.1:4183';

export default defineConfig({
  testDir: './tests/browser',
  use: { baseURL: origin },
  webServer: {
    command: 'pnpm exec vite preview --host 127.0.0.1 --port 4183 --strictPort',
    url: origin + '/lti-sys-calc/',
    reuseExistingServer: true,
  },
  projects: [
    { name: 'desktop-chromium', use: devices['Desktop Chrome'] },
    { name: 'mobile-webkit', use: { ...devices['iPhone 13 Mini'], browserName: 'webkit' } },
  ],
});
