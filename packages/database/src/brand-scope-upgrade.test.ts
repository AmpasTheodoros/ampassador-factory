import { describe, it, expect } from "vitest";
import { mkdtempSync, readdirSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Db, LOCAL_BOOTSTRAP, findMigrationsDir, runMigrations } from "./db";

/**
 * The upgrade a deployed database actually takes (staging has 0001-0014): existing workspaces with content, then 0015
 * (seeds both owner brands everywhere and moves existing content onto the seeded primary), 0016, and 0017 (scopes the
 * owner's brands to the owner's workspace). Fresh-database tests cannot see this: they never have pre-0015 rows.
 */
const W_OWNER = "a0000000-0000-4000-8000-000000000001";
const W_CLIENT = "b0000000-0000-4000-8000-000000000002";
const W_EMPTY = "c0000000-0000-4000-8000-000000000003";
const W_EDITED = "d0000000-0000-4000-8000-000000000004";

async function upTo(db: Db, all: string, last: string, tmp: string) {
  for (const f of readdirSync(all).filter((f) => f.endsWith(".sql") && f <= last)) copyFileSync(join(all, f), join(tmp, f));
  const admin = {
    exec: async (sql: string) => void (await db.pg.exec(sql)),
    rows: async (sql: string, p?: unknown[]) => (await db.pg.query(sql, p)).rows as Record<string, unknown>[],
  };
  return runMigrations(admin, tmp);
}
const research = (db: Db, id: string, ws: string) =>
  db.pg.query(
    `insert into research_configs (id, workspace_id, name, market, audience, created_by) values ($1, $2, 'r', 'm', 'a', 'user:x')`,
    [id, ws],
  );
const brands = async (db: Db, ws: string) =>
  (
    await db.pg.query<{ id: string; slug: string; name: string; is_primary: boolean; profile: Record<string, unknown> }>(
      `select id, slug, name, is_primary, profile from brands where workspace_id = $1 order by is_primary desc, slug`,
      [ws],
    )
  ).rows;

describe("0017 on a database that already ran 0015 with real content", () => {
  it("client workspaces end with one neutral brand that keeps their content; nothing is lost or re-pointed", async () => {
    const all = findMigrationsDir();
    const tmp = mkdtempSync(join(tmpdir(), "aaf-upgrade-"));
    const db = await Db.open({ migrate: false });
    try {
      await db.pg.exec(LOCAL_BOOTSTRAP);
      await upTo(db, all, "0014_content_intelligence.sql", tmp);
      for (const [id, name] of [
        [W_OWNER, "Theo"],
        [W_CLIENT, "Client Co"],
        [W_EMPTY, "Empty"],
        [W_EDITED, "Edited"],
      ] as const)
        await db.pg.query(`insert into workspaces (id, name) values ($1, $2)`, [id, name]);
      await research(db, "e0000000-0000-4000-8000-000000000001", W_OWNER);
      await research(db, "e0000000-0000-4000-8000-000000000002", W_CLIENT);
      await research(db, "e0000000-0000-4000-8000-000000000004", W_EDITED);

      await upTo(db, all, "0016_native_publishing.sql", tmp);
      // what 0015 did: every workspace has both brands, and existing content now points at the seeded primary
      for (const ws of [W_OWNER, W_CLIENT, W_EMPTY, W_EDITED])
        expect((await brands(db, ws)).map((b) => b.slug)).toEqual(["ampassador", "theodoros-ampas"]);
      const before = (await db.pg.query<{ id: string; brand_id: string }>(`select id, brand_id from research_configs order by id`)).rows;
      // the owner made something for the personal brand; another workspace edited its seeded primary
      const ownerPersonal = (await brands(db, W_OWNER)).find((b) => b.slug === "theodoros-ampas")!.id;
      await db.pg.query(`update research_configs set brand_id = $1 where id = 'e0000000-0000-4000-8000-000000000001'`, [ownerPersonal]);
      await db.pg.query(
        `update brands set name = 'Edited Brand', updated_at = now() + interval '1 second' where workspace_id = $1 and is_primary`,
        [W_EDITED],
      );

      const r = await upTo(db, all, "0017_brand_scope.sql", tmp);
      expect(r.applied).toEqual(["0017_brand_scope.sql"]);

      // a client with content: one neutral brand, the SAME id its content refers to
      const client = await brands(db, W_CLIENT);
      expect(client.map((b) => [b.slug, b.name, b.is_primary, b.profile])).toEqual([["main", "Client Co", true, {}]]);
      expect(client[0]!.id).toBe(before.find((x) => x.id === "e0000000-0000-4000-8000-000000000002")!.brand_id);
      // an empty workspace: one neutral brand
      expect((await brands(db, W_EMPTY)).map((b) => [b.slug, b.name])).toEqual([["main", "Empty"]]);
      // an edited brand is left exactly as it is (its unused personal seed goes)
      expect((await brands(db, W_EDITED)).map((b) => [b.slug, b.name])).toEqual([["ampassador", "Edited Brand"]]);
      // the owner's personal brand is kept because content was made for it; the primary waits for configuration
      expect((await brands(db, W_OWNER)).map((b) => b.slug)).toEqual(["main", "theodoros-ampas"]);
      // no content row changed its brand
      const after = (await db.pg.query<{ id: string; brand_id: string }>(`select id, brand_id from research_configs order by id`)).rows;
      expect(after.find((x) => x.id === "e0000000-0000-4000-8000-000000000001")!.brand_id).toBe(ownerPersonal);
      expect(after.filter((x) => x.id !== "e0000000-0000-4000-8000-000000000001")).toEqual(
        before.filter((x) => x.id !== "e0000000-0000-4000-8000-000000000001"),
      );
      // a workspace created after 0017 gets only its own neutral brand
      await db.pg.query(`insert into workspaces (id, name) values ('f0000000-0000-4000-8000-000000000005', 'New Client')`);
      expect((await brands(db, "f0000000-0000-4000-8000-000000000005")).map((b) => [b.slug, b.name])).toEqual([["main", "New Client"]]);
      // the configuration function refuses anyone who is not an owner/admin of that workspace (here: no signed-in user)
      await expect(db.pg.query(`select app_configure_owner_brands($1)`, [W_OWNER])).rejects.toThrow(/forbidden/);
    } finally {
      await db.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
