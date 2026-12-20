import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir: './specs',
  outputDir: '../../workspace/browser-tests/results',
  reporter: [
    ['list'],
    ['html', {outputFolder: '../../workspace/browser-tests/report', open: 'never'}]
  ],
  workers: 2,
  retries: 0,
  timeout: 45_000,
  use: {
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    serviceWorkers: 'block'
  },
  projects: [
    {name: 'mobile-390', use: {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true}},
    {name: 'desktop', use: {viewport: {width: 1280, height: 900}}}
  ]
});
