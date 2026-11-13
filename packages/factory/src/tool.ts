import { z } from "zod";
import { DomainError } from "@aaf/core";
import type { ToolDef, ToolGateway } from "@aaf/tools";
import { FactoryStore } from "./store";
import { VIDEO_TOOL, type User, type VideoApprovalPayload } from "./workflows";

const Payload = z.object({
  renderId: z.uuid(),
  projectId: z.uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  scriptId: z.uuid(),
  scriptHash: z.string().min(16),
  title: z.string().min(1).max(120),
  durationMs: z.number().int().positive(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  templateId: z.string().max(40),
});

/**
 * Final video approval. Covers ONE rendered file, identified by its sha-256, made from ONE locked script version.
 * A revision renders a new file, which needs its own approval; an approval never carries over to a different file.
 * Execution only releases the video for publishing: nothing is published or sent.
 */
export const videoApproveFinal: ToolDef<VideoApprovalPayload> = {
  toolId: VIDEO_TOOL,
  description: "Release one exact rendered video (by sha-256) for publishing. Publishes nothing.",
  connector: "internal",
  requiredScopes: ["drafts:write"],
  riskTier: "draft",
  idempotency: "natural",
  rateLimitPerMin: 30,
  approvalPolicy: "always",
  inputSchema: Payload,
  outputSchema: z.object({ released: z.literal(true), renderId: z.string(), sha256: z.string(), published: z.literal(false) }),
  timeoutMs: 10_000,
  retry: { max: 1, backoffMs: 1 },
  auditFields: ["renderId", "projectId", "sha256", "scriptHash"],
  summarize: (i) =>
    `Final video "${i.title}" (${(i.durationMs / 1000).toFixed(1)}s, ${i.width}x${i.height}) released for publishing; not published by this approval`,
  async execute(ctx, i) {
    const f = new FactoryStore(ctx.store.db);
    const r = await f.getRender(ctx.workspaceId, i.renderId);
    if (!r || r["status"] !== "succeeded" || r["sha256"] !== i.sha256 || r["scriptHash"] !== i.scriptHash || r["projectId"] !== i.projectId)
      throw new DomainError("permanent", "The render no longer matches what was approved");
    await f.updateProject(ctx.workspaceId, i.projectId, { status: "approved" });
    return { released: true as const, renderId: i.renderId, sha256: i.sha256, published: false as const };
  },
};

/** Asks for approval of the current render of a project. */
export async function requestVideoApproval(gateway: ToolGateway, f: FactoryStore, ws: string, u: User, renderId: string) {
  const r = await f.getRender(ws, renderId);
  if (!r || r["status"] !== "succeeded" || !r["sha256"]) throw new DomainError("invalid_input", "Only a finished render can be approved");
  const cine = (r["styleParams"] as { cinematic?: { quality?: string } } | null)?.cinematic;
  if (cine && cine.quality !== "final")
    throw new DomainError("invalid_input", "Only a final cinematic render can be approved for publishing; stills and previews are for review");
  const s = await f.getScript(ws, String(r["scriptId"]));
  if (!s || s["status"] !== "locked") throw new DomainError("invalid_input", "The script of this render is not locked");
  const payload: VideoApprovalPayload = {
    renderId,
    projectId: String(r["projectId"]),
    sha256: String(r["sha256"]),
    scriptId: String(s["id"]),
    scriptHash: String(r["scriptHash"]),
    title: String(s["title"]).slice(0, 120),
    durationMs: Number(r["durationMs"]),
    width: Number(r["width"]),
    height: Number(r["height"]),
    templateId: String(r["templateId"]),
  };
  const res = await gateway.invoke({
    workspaceId: ws,
    actor: { id: u.id, kind: "user" },
    toolId: VIDEO_TOOL,
    input: payload,
    idempotencyKey: `video:${renderId}:${payload.sha256}`,
    sourceContext: { kind: "video_final", renderId, projectId: payload.projectId, delivery: "release_for_publishing" },
  });
  if (res.status !== "queued_for_approval")
    throw new DomainError(
      res.status === "denied" ? res.code : "unexpected",
      res.status === "denied" ? res.reason : "Video approval must wait for a person",
    );
  await f.setRenderApproval(ws, renderId, res.approvalId);
  return res.approvalId;
}
