import { defineConfig } from "vitest/config";
// Hosted staging is one shared database reached over a long network path: run files one at a time and allow for the latency.
const staging = process.env.AAF_TEST_BACKEND === "staging";
export default defineConfig({
  test: { testTimeout: staging ? 300000 : 60000, hookTimeout: staging ? 120000 : 60000, fileParallelism: !staging },
});
