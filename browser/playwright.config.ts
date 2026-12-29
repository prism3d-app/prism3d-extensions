import { defineConfig } from "@playwright/test";

export default defineConfig({
  testMatch: "*.browser.ts",
  use: { browserName: "chromium" },
});
