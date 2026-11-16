import { newId } from "@aaf/core";
import type { Queryable, Row } from "@aaf/database";
import { scriptHash, type ScriptContent } from "./script";
import { StyleParams, type Blueprint } from "./styles";

/** Content Factory persistence. Every method is scoped by workspace (on top of RLS). */
export class FactoryStore {
  constructor(public readonly db: Queryable) {}

  // ---------------------------------------------------------------- research
  async addReference(
    ws: string,
    r: {
      kind: string;
      url?: string | null;
      platform?: string | null;
      creator?: string | null;
      title: string;
      notes?: string;
      hookText?: string | null;
      observations?: Record<string, string>;
      metrics?: Record<string, { value: number; source: string; at: string }>;
      authorized: boolean;
      by: string;
    },
  ) {
    const id = newId();
    await this.db.query(
      `insert into factory_references(id,workspace_id,kind,url,platform,creator,title,notes,hook_text,observations,metrics,authorized,created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        id,
        ws,
        r.kind,
        r.url ?? null,
        r.platform ?? null,
        r.creator ?? null,
        r.title,
        r.notes ?? "",
        r.hookText ?? null,
        r.observations ?? {},
        r.metrics ?? {},
        r.authorized,
        r.by,
      ],
    );
    return id;
  }
  listReferences(ws: string): Promise<Row[]> {
    return this.db.query(`select * from factory_references where workspace_id=$1 order by created_at desc limit 200`, [ws]);
  }
  async getReference(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from factory_references where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }

  // ---------------------------------------------------------------- scripts
  async insertScript(
    ws: string,
    s: {
      content: ScriptContent;
      by: string;
      parentId?: string | null;
      lineageId?: string;
      version?: number;
      model?: unknown;
      referenceId?: string | null;
      researchOpportunityId?: string | null;
      /** the brand chosen for a new script; versions and research scripts inherit theirs in the database */
      brandId?: string | null;
    },
  ) {
    const id = newId();
    const lineageId = s.lineageId ?? id;
    await this.db.query(
      `insert into factory_scripts(id,workspace_id,lineage_id,version,parent_id,title,content,content_hash,origin,model,reference_id,created_by,research_opportunity_id,brand_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        id,
        ws,
        lineageId,
        s.version ?? 1,
        s.parentId ?? null,
        s.content.title,
        s.content,
        scriptHash(s.content),
        s.content.origin,
        s.model ?? null,
        s.referenceId ?? null,
        s.by,
        s.researchOpportunityId ?? null,
        s.brandId ?? null,
      ],
    );
    return id;
  }
  async getScript(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from factory_scripts where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }
  /** Latest version of every script lineage. */
  listScripts(ws: string, brandId?: string | null): Promise<Row[]> {
    return this.db
      .query(
        `select distinct on (lineage_id) * from factory_scripts where workspace_id=$1 and ($2::uuid is null or brand_id=$2::uuid) order by lineage_id, version desc`,
        [ws, brandId ?? null],
      )
      .then((r) => r.sort((a, b) => String(b["createdAt"]).localeCompare(String(a["createdAt"]))));
  }
  listVersions(ws: string, lineageId: string): Promise<Row[]> {
    return this.db.query(
      `select id,version,status,origin,created_at,content_hash from factory_scripts where workspace_id=$1 and lineage_id=$2 order by version desc`,
      [ws, lineageId],
    );
  }
  /** A new version of a lineage (editing a locked script, a revision, a variation). */
  async newVersion(ws: string, parent: Row, content: ScriptContent, by: string, model?: unknown) {
    const v =
      (
        await this.db.query<{ v: number }>(`select max(version)::int as v from factory_scripts where workspace_id=$1 and lineage_id=$2`, [
          ws,
          parent["lineageId"],
        ])
      )[0]?.v ?? 0;
    return this.insertScript(ws, {
      content,
      by,
      parentId: String(parent["id"]),
      lineageId: String(parent["lineageId"]),
      version: v + 1,
      model,
      referenceId: (parent["referenceId"] as string) ?? null,
      researchOpportunityId: (parent["researchOpportunityId"] as string) ?? null,
    });
  }
  /** Edits a draft in place; a locked script cannot be edited (the database refuses it too). */
  async updateDraft(ws: string, id: string, content: ScriptContent): Promise<boolean> {
    const r = await this.db.query(
      `update factory_scripts set content=$3, content_hash=$4, title=$5, origin=$6 where workspace_id=$1 and id=$2 and status='draft' returning id`,
      [ws, id, content, scriptHash(content), content.title, content.origin],
    );
    return r.length === 1;
  }
  async lockScript(ws: string, id: string, by: string): Promise<boolean> {
    const r = await this.db.query(
      `update factory_scripts set status='locked', locked_at=now(), locked_by=$3 where workspace_id=$1 and id=$2 and status='draft' returning id`,
      [ws, id, by],
    );
    return r.length === 1;
  }

  // ---------------------------------------------------------------- styles
  async insertStyle(ws: string, s: { name: string; baseTemplate: string; params: StyleParams; blueprint?: Blueprint | null; by: string }) {
    const id = newId();
    await this.db.query(
      `insert into factory_styles(id,workspace_id,name,base_template,params,blueprint,created_by) values ($1,$2,$3,$4,$5,$6,$7)`,
      [id, ws, s.name, s.baseTemplate, s.params, s.blueprint ?? null, s.by],
    );
    return id;
  }
  /** Saved styles are reusable configuration (not approved artefacts): their dials may change; projects keep their own copy. */
  async updateStyleParams(ws: string, id: string, params: StyleParams) {
    const r = await this.db.query(`update factory_styles set params=$3 where workspace_id=$1 and id=$2 returning id`, [ws, id, StyleParams.parse(params)]);
    return r.length === 1;
  }
  listStyles(ws: string): Promise<Row[]> {
    return this.db.query(`select * from factory_styles where workspace_id=$1 order by created_at desc`, [ws]);
  }
  async getStyle(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from factory_styles where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }

  // ---------------------------------------------------------------- projects and renders
  async insertProject(
    ws: string,
    p: { scriptId: string; templateId: string; params: StyleParams; styleId?: string | null; voice: string; by: string },
  ) {
    const id = newId();
    await this.db.query(
      `insert into factory_projects(id,workspace_id,script_id,template_id,style_params,style_id,voice,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, ws, p.scriptId, p.templateId, p.params, p.styleId ?? null, p.voice, p.by],
    );
    return id;
  }
  async getProject(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from factory_projects where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }
  listProjects(ws: string, brandId?: string | null): Promise<Row[]> {
    return this.db.query(
      `select p.*, s.title, s.version as script_version, r.status as render_status, r.version as render_version, r.duration_ms, r.approval_id
       from factory_projects p join factory_scripts s on s.id=p.script_id left join factory_renders r on r.id=p.current_render_id
       where p.workspace_id=$1 and ($2::uuid is null or p.brand_id=$2::uuid) order by p.updated_at desc`,
      [ws, brandId ?? null],
    );
  }
  async updateProject(
    ws: string,
    id: string,
    patch: { scriptId?: string; status?: string; currentRenderId?: string; templateId?: string; params?: StyleParams; voice?: string },
  ) {
    await this.db.query(
      `update factory_projects set script_id=coalesce($3::uuid,script_id), status=coalesce($4,status), current_render_id=coalesce($5::uuid,current_render_id),
         template_id=coalesce($6,template_id), style_params=coalesce($7::jsonb,style_params), voice=coalesce($8,voice), updated_at=now()
       where workspace_id=$1 and id=$2`,
      [
        ws,
        id,
        patch.scriptId ?? null,
        patch.status ?? null,
        patch.currentRenderId ?? null,
        patch.templateId ?? null,
        patch.params ? JSON.stringify(patch.params) : null,
        patch.voice ?? null,
      ],
    );
  }
  async insertRender(
    ws: string,
    r: {
      projectId: string;
      scriptId: string;
      scriptHash: string;
      templateId: string;
      params: StyleParams;
      voice: string;
      renderer: string;
      by: string;
    },
  ) {
    const id = newId();
    const v =
      (
        await this.db.query<{ v: number }>(
          `select coalesce(max(version),0)::int as v from factory_renders where workspace_id=$1 and project_id=$2`,
          [ws, r.projectId],
        )
      )[0]!.v + 1;
    await this.db.query(
      `insert into factory_renders(id,workspace_id,project_id,version,script_id,script_hash,template_id,style_params,voice,renderer,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, ws, r.projectId, v, r.scriptId, r.scriptHash, r.templateId, r.params, r.voice, r.renderer, r.by],
    );
    return { id, version: v };
  }
  async getRender(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from factory_renders where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }
  listRenders(ws: string, projectId: string): Promise<Row[]> {
    return this.db.query(`select * from factory_renders where workspace_id=$1 and project_id=$2 order by version desc`, [ws, projectId]);
  }
  async setRenderJob(ws: string, id: string, jobId: string) {
    await this.db.query(`update factory_renders set job_id=$3 where workspace_id=$1 and id=$2`, [ws, id, jobId]);
  }
  /**
   * queued -> running. A render left 'running' longer than `staleSeconds` lost its worker (crash, killed process) and
   * may be claimed again; a render produces a new file, so re-running it can never duplicate an external effect.
   */
  async claimRender(ws: string, id: string, staleSeconds = 900): Promise<boolean> {
    return (
      (
        await this.db.query(
          `update factory_renders set status='running', started_at=now(), error=null where workspace_id=$1 and id=$2
           and (status='queued' or (status='running' and coalesce(heartbeat_at, started_at) < now() - make_interval(secs => $3)))
         returning id`,
          [ws, id, staleSeconds],
        )
      ).length === 1
    );
  }
  async finishRender(
    ws: string,
    id: string,
    r:
      | {
          ok: true;
          storageKey: string;
          storageBackend: "local" | "supabase";
          contentType: string;
          sha256: string;
          bytes: number;
          durationMs: number;
          width: number;
          height: number;
          probe: unknown;
          storyboard: unknown;
          critique: unknown;
          reusedBeats: string[];
          costEur: number;
          costNote: string;
        }
      | { ok: false; error: string },
  ) {
    if (r.ok)
      await this.db.query(
        `update factory_renders set status='succeeded', storage_backend=$15, content_type=$16, upload_verified_at=now(), storage_key=$3, sha256=$4, bytes=$5, duration_ms=$6, width=$7, height=$8, probe=$9, storyboard=$10, critique=$11, reused_beats=$12, cost_eur=$13, cost_note=$14, finished_at=now()
         where workspace_id=$1 and id=$2 and status='running'`,
        [
          ws,
          id,
          r.storageKey,
          r.sha256,
          r.bytes,
          r.durationMs,
          r.width,
          r.height,
          JSON.stringify(r.probe), // node-postgres sends JS arrays as SQL arrays: serialise every jsonb value
          JSON.stringify(r.storyboard),
          JSON.stringify(r.critique),
          JSON.stringify(r.reusedBeats),
          r.costEur,
          r.costNote,
          r.storageBackend,
          r.contentType,
        ],
      );
    else
      await this.db.query(
        `update factory_renders set status='failed', error=$3, finished_at=now() where workspace_id=$1 and id=$2 and status in ('queued','running')`,
        [ws, id, r.error.slice(0, 2000)],
      );
  }
  /** The worker proves it is alive (render heartbeat; the job lease is renewed alongside). */
  async heartbeatRender(ws: string, id: string) {
    await this.db.query(`update factory_renders set heartbeat_at=now() where workspace_id=$1 and id=$2 and status='running'`, [ws, id]);
  }
  /** running -> queued after a transient failure (e.g. storage unreachable), so the job's retry can claim it again. */
  async requeueRender(ws: string, id: string, error: string) {
    await this.db.query(
      `update factory_renders set status='queued', error=$3, heartbeat_at=null where workspace_id=$1 and id=$2 and status='running'`,
      [ws, id, error.slice(0, 2000)],
    );
  }
  async cancelRender(ws: string, id: string) {
    await this.db.query(
      `update factory_renders set status='canceled', finished_at=now() where workspace_id=$1 and id=$2 and status in ('queued','running')`,
      [ws, id],
    );
  }
  async setRenderApproval(ws: string, id: string, approvalId: string) {
    await this.db.query(`update factory_renders set approval_id=$3 where workspace_id=$1 and id=$2`, [ws, id, approvalId]);
  }
}
