import "server-only";
import { fixtureModel, fixtureReader, ModelRouter, TxBudgetLedger, dailyBudget, type NetworkReader } from "@aaf/brain";
import { networkRadarFromEnv } from "@aaf/jobs";
import { missingConfig } from "@aaf/integrations";
import { getEnv } from "./config";
import type { App } from "./runtime";
import { runtimeEnv } from "./services";

export type NetworkAccess =
  | { state: "ready"; reader: NetworkReader; fixture: boolean }
  | { state: "blocked"; reason: string; workspaceId: string; forbidden?: boolean };

/** The fixture runtime exists only under AAF_RUNTIME_MODE=e2e, which config refuses on Vercel. */
const fixturesOn = () => {
  const e = getEnv();
  return e.AAF_RUNTIME_MODE === "e2e" && e.AAF_NETWORKRADAR_FIXTURES === "1";
};

/**
 * One NetworkRadar credential maps to one owner's network, so access is bound to one workspace and to its owner or admin.
 * Every other tenant, and any lower role, is refused before a reader exists.
 */
export function networkAccess(app: App): NetworkAccess {
  const blocked = (reason: string, forbidden?: boolean): NetworkAccess => ({
    state: "blocked",
    reason,
    workspaceId: app.workspaceId,
    forbidden,
  });
  if (app.role !== "owner" && app.role !== "admin")
    return blocked("Relationship data is limited to the workspace owner or an admin.", true);
  if (fixturesOn()) {
    if (app.user.email !== getEnv().AAF_DEV_EMAIL) return blocked("NetworkRadar is connected to a different workspace.", true);
    return { state: "ready", reader: fixtureReader(), fixture: true };
  }
  const env = runtimeEnv();
  const missing = missingConfig(env);
  if (missing.length)
    return blocked(`NetworkRadar is not configured: set ${missing.join(" and ")} (a server-enforced read-only nrro_ key).`);
  if (!env.AAF_NETWORKRADAR_WORKSPACE_ID) return blocked("NetworkRadar is not bound to a workspace: set AAF_NETWORKRADAR_WORKSPACE_ID.");
  const nr = networkRadarFromEnv(env, app.workspaceId);
  if (!nr) {
    return env.AAF_NETWORKRADAR_WORKSPACE_ID === app.workspaceId
      ? blocked("The NetworkRadar configuration was refused: the URL must be https and the key must be a read-only nrro_ key.")
      : blocked("NetworkRadar is connected to a different workspace.", true);
  }
  return { state: "ready", reader: nr, fixture: false };
}

/** Follow-ups use the workspace's real model router, except in the fixture runtime, whose model is labelled as fake everywhere. */
export function followUpDeps(app: App, fixture: boolean) {
  if (!fixture) return app.deps;
  return {
    ...app.deps,
    router: new ModelRouter(app.store, [fixtureModel], { ledger: new TxBudgetLedger(app.store.db, dailyBudget(runtimeEnv())) }),
  };
}

export const PERSON_ID = /^[\w-]{1,64}$/;
