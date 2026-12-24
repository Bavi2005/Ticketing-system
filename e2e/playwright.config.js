const { defineConfig } = require("@playwright/test");
module.exports = defineConfig({
  testDir: "./tests",
  workers: 1, // the steps share one database
  timeout: 90000,
  globalSetup: "./seed.js",
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: "http://localhost:8080",
    timezoneId: "Asia/Kuala_Lumpur",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || undefined },
  },
  // The same entry point as production: static frontend, proxy and API.
  webServer: { command: "node start.js", cwd: "..", url: "http://localhost:8080/ready", timeout: 60000, reuseExistingServer: false },
});
