import { describe, it, expect } from "vitest";
import { openRealPgHarness, type RealPgHarness } from "./live";

/**
 * What a HOSTED Supabase project does that a bare PostgreSQL does not: new objects in public are granted to
 * anon/authenticated/service_role by default (docs: "Default privileges differ between projects"; existing projects get
 * select/insert/update/delete/truncate/references/trigger on tables, execute on functions, usage/select/update on sequences).
 * Used to prove our migrations still end with the intended grants on such a project. Simulation, not a Supabase project.
 */
const SUPABASE_DEFAULT_PRIVILEGES_SIM = `
do $$ begin if not exists (select from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if; end $$;
alter default privileges in schema public grant select, insert, update, delete, truncate, references, trigger on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
alter default privileges in schema public grant usage, select, update on sequences to anon, authenticated, service_role;
`;

/**
 * Hosted Supabase grants new public objects to anon/authenticated/service_role by default; a bare PostgreSQL does not.
 * This applies those default privileges BEFORE our migrations (a simulation, see SUPABASE_DEFAULT_PRIVILEGES_SIM) and requires
 * that the resulting privileges of the roles we rely on are IDENTICAL to a database without them. Local real PostgreSQL only
 * (needs to create a database); against a hosted project the grant-matrix test in realpg.test.ts is the live check.
 */
const on = process.env.AAF_TEST_BACKEND === "realpg";

async function snapshot(h: RealPgHarness) {
  const rows = (sql: string) => h.admin.query<Record<string, unknown>>(sql);
  const tables = await rows(
    `select grantee, table_name, string_agg(privilege_type, ',' order by privilege_type) p from information_schema.role_table_grants
     where table_schema='public' and grantee in ('anon','authenticated','aaf_service','service_role') group by 1,2 order by 1,2`,
  );
  const cols = await rows(
    `select grantee, table_name, column_name, privilege_type from information_schema.column_privileges
     where table_schema='public' and grantee in ('anon','authenticated','aaf_service','service_role') order by 1,2,3,4`,
  );
  const fns = await rows(
    `select r.rolname grantee, p.proname, has_function_privilege(r.oid, p.oid, 'execute') x from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     cross join (select oid, rolname from pg_roles where rolname in ('anon','authenticated','aaf_service','service_role')) r
     where n.nspname='public' order by 1,2`,
  );
  const seqs = await rows(
    `select r.rolname grantee, c.relname, has_sequence_privilege(r.oid, c.oid, 'usage,select,update') x from pg_class c join pg_namespace n on n.oid=c.relnamespace
     cross join (select oid, rolname from pg_roles where rolname in ('anon','authenticated','aaf_service','service_role')) r
     where n.nspname='public' and c.relkind='S' order by 1,2`,
  );
  return { tables, cols, fns, seqs };
}

describe.skipIf(!on)("migrations under hosted-Supabase default privileges (simulated)", () => {
  it("end with the same privileges for anon / authenticated / aaf_service as on a plain PostgreSQL", async () => {
    const plain = await openRealPgHarness();
    const hosted = await openRealPgHarness({ extraBootstrapSql: SUPABASE_DEFAULT_PRIVILEGES_SIM });
    try {
      const a = await snapshot(plain);
      const b = await snapshot(hosted);
      // service_role (Supabase's BYPASSRLS role) only exists in the simulation; it is never used by this app and the Data API must be off.
      const without = <T extends Record<string, unknown>>(x: T[]) => x.filter((r) => r.grantee !== "service_role");
      expect(without(b.tables)).toEqual(without(a.tables));
      expect(without(b.cols)).toEqual(without(a.cols));
      expect(without(b.fns)).toEqual(without(a.fns));
      expect(without(b.seqs)).toEqual(without(a.seqs));
      // and Supabase's own BYPASSRLS role ends up with nothing on our objects
      expect(b.tables.filter((r) => r.grantee === "service_role")).toEqual([]);
      expect(b.fns.filter((r) => r.grantee === "service_role" && r.x === true)).toEqual([]);
      expect(b.seqs.filter((r) => r.grantee === "service_role" && r.x === true)).toEqual([]);
    } finally {
      await plain.close();
      await hosted.close();
    }
  }, 120_000);
});
