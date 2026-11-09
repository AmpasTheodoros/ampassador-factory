import { describe, it, expect, afterEach, vi } from "vitest";
import { testUsers } from "./testing";

describe("testUsers", () => {
  afterEach(() => vi.unstubAllEnvs());
  const defaults = { UA: "11111111-0000-4000-8000-00000000000a" };

  it("keeps the fixed ids on a throw-away database", () => {
    vi.stubEnv("AAF_TEST_BACKEND", "realpg");
    expect(testUsers(defaults)).toEqual(defaults);
  });

  it("gives every harness new ids on shared staging", () => {
    vi.stubEnv("AAF_TEST_BACKEND", "staging");
    const a = testUsers(defaults).UA;
    expect(a).not.toBe(defaults.UA);
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(testUsers(defaults).UA).not.toBe(a);
  });
});
