import { defineConfig } from "@playwright/test";
import os from "node:os";
import path from "node:path";

const PORT = 3107;
export default defineConfig({
  testDir: "./e2e",
  testIgnore: /supabase-staging/,
  timeout: 60_000,
  workers: 1,
  use: { baseURL: `http://localhost:${PORT}` },
  webServer: {
    command: `npx next start -p ${PORT}`,
    port: PORT,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      AAF_DATA_DIR: ":memory:",
      AAF_RUNTIME_MODE: "e2e",
      AAF_BRANDS_ALL_WORKSPACES: "1", // test users get the owner's brands (migration 0017); never on a hosted deployment
      AAF_NETWORKRADAR_FIXTURES: "1",
      AAF_PUBLISHER_FIXTURES: "1",
      AAF_MEDIA_DIR: path.join(os.tmpdir(), "aaf-e2e-media"),
      AAF_RENDER_MODE: "in_process",
      AAF_APP_ORIGIN: `http://localhost:${PORT}`, // builds the local public-media URLs the mock provider fetches
      NODE_ENV: "production",
      AAF_DEV_EMAIL: "owner@example.test",
      AAF_DEV_PASSWORD: "owner-password-1",
      AAF_DEV_EMAIL_2: "other@example.test",
      AAF_DEV_PASSWORD_2: "other-password-2",
    },
  },
});
