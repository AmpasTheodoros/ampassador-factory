import "server-only";
import { attachDatabasePool } from "@vercel/functions";
import { Db, PgDatabase, PgliteDatabase, type Database } from "@aaf/database";
import { authProviderName, getEnv, isProd, productionProblems } from "./config";
import { LOCAL_AUTH_SQL, seedDevUser } from "./auth/local";

export interface DbHandle {
  database: Database;
  /** Dedicated pool for budget-ledger transactions (pooled Postgres only). */
  ledger?: Database;
  /** Present only for the embedded database (dev/e2e). Never used for request handling. */
  embedded?: Db;
}

const g = globalThis as unknown as { __aafDb?: Promise<DbHandle> };

async function open(): Promise<DbHandle> {
  const env = getEnv();
  if (isProd(env)) {
    const problems = productionProblems(env);
    if (problems.length) throw new Error(`Production configuration invalid: ${problems.map((p) => p.key).join(", ")}`);
  }
  if (env.DATABASE_URL) {
    const database = new PgDatabase({ connectionString: env.DATABASE_URL, max: env.DATABASE_POOL_MAX, sslCa: env.DATABASE_SSL_CA });
    // Refuse to serve if the connection role could bypass RLS (superuser, BYPASSRLS, or table owner).
    attachDatabasePool(database.nativePool); // Vercel keeps the function alive until idle clients are closed; a no-op elsewhere
    if (isProd(env) || env.AAF_RUNTIME_MODE === "e2e") await database.assertLeastPrivilege(); // the e2e run against a real Postgres exercises the guard too
    const ledger = new PgDatabase({ connectionString: env.DATABASE_URL, max: env.DATABASE_LEDGER_POOL_MAX, sslCa: env.DATABASE_SSL_CA });
    attachDatabasePool(ledger.nativePool);
    return { database, ledger };
  }
  if (isProd(env)) throw new Error("DATABASE_URL is required in production");
  const embedded = await Db.open({ dataDir: env.AAF_DATA_DIR === ":memory:" ? undefined : env.AAF_DATA_DIR });
  if (authProviderName(env) === "local") {
    await embedded.exec(LOCAL_AUTH_SQL);
  }
  const database = new PgliteDatabase(embedded);
  if (authProviderName(env) === "local" && env.AAF_DEV_EMAIL && env.AAF_DEV_PASSWORD)
    await seedDevUser(database, env.AAF_DEV_EMAIL, env.AAF_DEV_PASSWORD);
  if (authProviderName(env) === "local" && env.AAF_DEV_EMAIL_2 && env.AAF_DEV_PASSWORD_2)
    await seedDevUser(database, env.AAF_DEV_EMAIL_2, env.AAF_DEV_PASSWORD_2);
  return { database, embedded };
}

export function getDb(): Promise<DbHandle> {
  return (g.__aafDb ??= open().catch((e) => {
    g.__aafDb = undefined; // allow retry after a transient failure
    throw e;
  }));
}
