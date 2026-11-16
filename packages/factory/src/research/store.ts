import { newId } from "@aaf/core";
import type { Queryable, Row } from "@aaf/database";
import type { ResearchConfigInput, ObservedItem } from "./types";
import type { ExtractedQuestion } from "./questions";
import type { QuestionCluster } from "./cluster";
import type { Opportunity } from "./opportunities";
import type { ItemSignals } from "./signals";

const j = (v: unknown) => JSON.stringify(v); // node-postgres sends JS arrays as SQL arrays: serialise every jsonb value

/** Content Intelligence persistence. Every method is scoped by workspace (on top of RLS). */
export class ResearchStore {
  constructor(public readonly db: Queryable) {}

  // ---------------------------------------------------------------- configs
  async insertConfig(ws: string, c: ResearchConfigInput, by: string, brandId?: string | null) {
    const id = newId();
    await this.db.query(
      `insert into research_configs(id,workspace_id,name,market,audience,countries,languages,platforms,competitors,keywords,topics,period_days,budget_usd,max_items,permitted_use_confirmed,created_by,brand_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
      [
        id,
        ws,
        c.name,
        c.market,
        c.audience,
        c.countries,
        c.languages,
        c.platforms,
        c.competitors,
        c.keywords,
        c.topics,
        c.periodDays,
        c.budgetUsd,
        c.maxItems,
        c.permittedUseConfirmed,
        by,
        brandId ?? null,
    ],
    );
    return id;
  }
  async updateConfig(ws: string, id: string, c: ResearchConfigInput) {
    const r = await this.db.query(
      `update research_configs set name=$3,market=$4,audience=$5,countries=$6,languages=$7,platforms=$8,competitors=$9,keywords=$10,topics=$11,
         period_days=$12,budget_usd=$13,max_items=$14,permitted_use_confirmed=$15,updated_at=now() where workspace_id=$1 and id=$2 returning id`,
      [
        ws,
        id,
        c.name,
        c.market,
        c.audience,
        c.countries,
        c.languages,
        c.platforms,
        c.competitors,
        c.keywords,
        c.topics,
        c.periodDays,
        c.budgetUsd,
        c.maxItems,
        c.permittedUseConfirmed,
      ],
    );
    return r.length === 1;
  }
  listConfigs(ws: string, brandId?: string | null): Promise<Row[]> {
    return this.db.query(
      `select * from research_configs where workspace_id=$1 and ($2::uuid is null or brand_id=$2::uuid) order by updated_at desc`,
      [ws, brandId ?? null],
    );
  }
  async getConfig(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from research_configs where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }

  // ---------------------------------------------------------------- runs
  async insertRun(
    ws: string,
    r: {
      configId: string;
      source: string;
      mode: "live" | "manual" | "connected";
      provider?: string | null;
      actor?: string | null;
      input: unknown;
      budgetUsd?: number | null;
      estimatedUsd?: number | null;
      status?: string;
      costNote?: string;
      by: string;
    },
  ) {
    const id = newId();
    await this.db.query(
      `insert into research_runs(id,workspace_id,config_id,source,mode,provider,provider_actor,input,budget_usd,estimated_usd,status,cost_note,created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        id,
        ws,
        r.configId,
        r.source,
        r.mode,
        r.provider ?? null,
        r.actor ?? null,
        j(r.input),
        r.budgetUsd ?? null,
        r.estimatedUsd ?? null,
        r.status ?? "starting",
        r.costNote ?? "",
        r.by,
      ],
    );
    return id;
  }
  async getRun(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from research_runs where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }
  listRuns(ws: string, configId: string): Promise<Row[]> {
    return this.db.query(`select * from research_runs where workspace_id=$1 and config_id=$2 order by created_at desc limit 50`, [
      ws,
      configId,
    ]);
  }
  async markRunStarted(ws: string, id: string, providerRunId: string, datasetId: string | null) {
    await this.db.query(
      `update research_runs set status='running', provider_run_id=$3, provider_dataset_id=$4 where workspace_id=$1 and id=$2 and status='starting'`,
      [ws, id, providerRunId, datasetId],
    );
  }
  /** Compare-and-set, so two refreshes of the same run cannot both ingest it. */
  async claimRunForIngest(ws: string, id: string): Promise<boolean> {
    return (
      (
        await this.db.query(
          `update research_runs set status='ingesting' where workspace_id=$1 and id=$2 and status='running' returning id`,
          [ws, id],
        )
      ).length === 1
    );
  }
  async finishRun(
    ws: string,
    id: string,
    r: {
      status: "succeeded" | "failed" | "aborted" | "timed_out";
      costUsd?: number | null;
      costNote?: string;
      itemsReceived?: number;
      itemsStored?: number;
      duplicates?: number;
      skipped?: number;
      questionsStored?: number;
      error?: string | null;
    },
  ) {
    await this.db.query(
      `update research_runs set status=$3, cost_usd=coalesce($4,cost_usd), cost_note=coalesce($5,cost_note), items_received=$6, items_stored=$7, duplicates=$8,
         skipped=$9, questions_stored=$10, error=$11, finished_at=now() where workspace_id=$1 and id=$2 and status in ('starting','running','ingesting')`,
      [
        ws,
        id,
        r.status,
        r.costUsd ?? null,
        r.costNote ?? null,
        r.itemsReceived ?? 0,
        r.itemsStored ?? 0,
        r.duplicates ?? 0,
        r.skipped ?? 0,
        r.questionsStored ?? 0,
        r.error?.slice(0, 1000) ?? null,
      ],
    );
  }

  // ---------------------------------------------------------------- items and questions
  /** Inserts one observation; returns its id, or null when the same platform post is already stored (de-duplicated). */
  async insertItem(
    ws: string,
    configId: string,
    runId: string,
    it: ObservedItem,
    signals: ItemSignals,
    provenance: Record<string, unknown>,
    observedAt: string,
  ): Promise<string | null> {
    const id = newId();
    const r = await this.db.query(
      `insert into research_items(id,workspace_id,config_id,run_id,platform,external_id,source_url,author_handle,author_followers,caption,hashtags,format,duration_sec,published_at,language,metrics,signals,provenance,observed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       on conflict (workspace_id, config_id, platform, external_id) do nothing returning id`,
      [
        id,
        ws,
        configId,
        runId,
        it.platform,
        it.externalId,
        it.sourceUrl,
        it.authorHandle,
        it.authorFollowers,
        it.caption,
        it.hashtags,
        it.format,
        it.durationSec,
        it.publishedAt,
        it.language,
        j(it.metrics),
        j(signals),
        j(provenance),
        observedAt,
      ],
    );
    return r.length ? id : null;
  }
  async itemIdByExternal(ws: string, configId: string, platform: string, externalId: string): Promise<string | null> {
    const r = await this.db.query<{ id: string }>(
      `select id from research_items where workspace_id=$1 and config_id=$2 and platform=$3 and external_id=$4`,
      [ws, configId, platform, externalId],
    );
    return r[0]?.id ?? null;
  }
  listItems(ws: string, configId: string, limit = 300): Promise<Row[]> {
    return this.db.query(
      `select * from research_items where workspace_id=$1 and config_id=$2 order by published_at desc nulls last, created_at desc limit $3`,
      [ws, configId, limit],
    );
  }
  async insertQuestion(
    ws: string,
    configId: string,
    runId: string,
    q: ExtractedQuestion,
    itemId: string | null,
    observedAt: string,
  ): Promise<boolean> {
    const r = await this.db.query(
      `insert into research_questions(id,workspace_id,config_id,run_id,item_id,origin,kind,text,text_hash,source_url,source_label,language,asked_at,observed_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict (workspace_id, config_id, text_hash) do nothing returning id`,
      [
        newId(),
        ws,
        configId,
        runId,
        itemId,
        q.origin,
        q.kind,
        q.text,
        q.textHash,
        q.sourceUrl,
        q.sourceLabel,
        q.language ?? null,
        q.askedAt,
        observedAt,
      ],
    );
    return r.length === 1;
  }
  listQuestions(ws: string, configId: string): Promise<Row[]> {
    return this.db.query(`select * from research_questions where workspace_id=$1 and config_id=$2 order by observed_at desc limit 2000`, [
      ws,
      configId,
    ]);
  }
  async deleteQuestion(ws: string, id: string) {
    await this.db.query(`delete from research_questions where workspace_id=$1 and id=$2`, [ws, id]);
  }

  // ---------------------------------------------------------------- clusters
  async replaceClusters(ws: string, configId: string, cs: QuestionCluster[]) {
    await this.db.query(`delete from research_clusters where workspace_id=$1 and config_id=$2`, [ws, configId]);
    for (const c of cs)
      await this.db.query(
        `insert into research_clusters(id,workspace_id,config_id,label,kind,question_ids,representative_ids,size,sample_size,source_count,first_at,last_at,languages,confidence,limitations,method)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          newId(),
          ws,
          configId,
          c.label,
          c.kind,
          c.questionIds,
          c.representativeIds,
          c.size,
          c.sampleSize,
          c.sourceCount,
          c.firstAt,
          c.lastAt,
          c.languages,
          c.confidence,
          c.limitations,
          c.method,
        ],
      );
  }
  listClusters(ws: string, configId: string): Promise<Row[]> {
    return this.db.query(
      `select * from research_clusters where workspace_id=$1 and config_id=$2 order by size desc, source_count desc, label`,
      [ws, configId],
    );
  }

  // ---------------------------------------------------------------- opportunities and the weekly plan
  async insertOpportunities(
    ws: string,
    configId: string,
    batch: { batchId: string; weekOf: string; origin: string; model: unknown; by: string },
    os: Opportunity[],
  ) {
    const ids: string[] = [];
    for (const [i, o] of os.entries()) {
      const id = newId();
      ids.push(id);
      await this.db.query(
        `insert into research_opportunities(id,workspace_id,config_id,batch_id,week_of,rank,score,score_parts,topic,audience,problem,evidence,pattern,angle,hook,format,style_template,confidence,uncertainty,commercial_reason,origin,model,created_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
        [
          id,
          ws,
          configId,
          batch.batchId,
          batch.weekOf,
          i + 1,
          o.score,
          j(o.scoreParts),
          o.topic,
          o.audience,
          o.problem,
          j(o.evidence),
          o.pattern,
          o.angle,
          o.hook,
          o.format,
          o.styleTemplate,
          o.confidence,
          o.uncertainty,
          o.commercialReason,
          batch.origin,
          batch.model === null ? null : j(batch.model),
          batch.by,
        ],
      );
    }
    return ids;
  }
  listOpportunities(ws: string, configId: string): Promise<Row[]> {
    return this.db.query(
      `select * from research_opportunities where workspace_id=$1 and config_id=$2 order by week_of desc, score desc, created_at desc limit 100`,
      [ws, configId],
    );
  }
  async getOpportunity(ws: string, id: string): Promise<Row | undefined> {
    return (await this.db.query(`select * from research_opportunities where workspace_id=$1 and id=$2`, [ws, id]))[0];
  }
  async updateOpportunity(
    ws: string,
    id: string,
    p: {
      status?: string;
      hook?: string;
      angle?: string;
      topic?: string;
      styleTemplate?: string;
      format?: string;
      scriptId?: string;
      by: string;
    },
  ) {
    const r = await this.db.query(
      `update research_opportunities set status=coalesce($3,status), hook=coalesce($4,hook), angle=coalesce($5,angle), topic=coalesce($6,topic),
         style_template=coalesce($7,style_template), format=coalesce($8,format), script_id=coalesce($9::uuid,script_id), edited_by=$10, updated_at=now()
       where workspace_id=$1 and id=$2 returning id`,
      [
        ws,
        id,
        p.status ?? null,
        p.hook ?? null,
        p.angle ?? null,
        p.topic ?? null,
        p.styleTemplate ?? null,
        p.format ?? null,
        p.scriptId ?? null,
        p.by,
      ],
    );
    return r.length === 1;
  }

  // ---------------------------------------------------------------- own-work evidence (factory_references kind 'evidence')
  listEvidence(ws: string): Promise<Row[]> {
    return this.db.query(`select * from factory_references where workspace_id=$1 and kind='evidence' order by created_at desc limit 100`, [
      ws,
    ]);
  }
  async approveEvidence(ws: string, id: string) {
    const r = await this.db.query(
      `update factory_references set verified_at=now() where workspace_id=$1 and id=$2 and kind='evidence' and verified_at is null returning id`,
      [ws, id],
    );
    return r.length === 1;
  }

  /** Our own inbox (a connected, permitted source): titles and summaries only, never the contact fields. */
  inboxTexts(ws: string, limit = 200): Promise<{ id: string; text: string; createdAt: string }[]> {
    return this.db.query(
      `select id, concat_ws('. ', title, summary) as text, created_at from inbox_items where workspace_id=$1 and is_demo=false order by created_at desc limit $2`,
      [ws, limit],
    );
  }
}
