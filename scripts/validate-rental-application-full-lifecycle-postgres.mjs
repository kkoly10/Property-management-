// Replay the full migration set, then run application and tenancy races under caller roles.
import { randomBytes } from "node:crypto";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";
import { validateRentalTour } from "./validate-rental-tour.mjs";
import { validateRentalApplicationLifecycle } from "./validate-rental-application-lifecycle.mjs";
import { validateRentalApplicationFullRaces, validateApplicationActivationVersusClose } from "./validate-rental-application-full-races-postgres.mjs";
import { validateFirstTimeAgreementSigning } from "./validate-first-time-agreement-signing.mjs";

function sqlLiteral(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return "'" + text.replaceAll("'", "''") + "'";
}
function substitute(sql, params) {
  return sql.replace(/\$(\d+)(?!\d)/g, (_match, num) => {
    const position = Number(num) - 1;
    if (position < 0 || position >= params.length) {
      throw new Error(`Missing safe test parameter: ${num}`);
    }
    return sqlLiteral(params[position]);
  });
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function expectDatabaseError(action, fragment) {
  try {
    await action();
  } catch (error) {
    if (String(error.message).includes(fragment)) return;
    throw error;
  }
  throw new Error(`Expected PostgreSQL refusal containing ${fragment}`);
}

// Each call uses a fresh psql connection while retaining the PGlite fixture's
// effective role and JWT GUCs; no ambient role is silently escalated.
function fixtureAdapter(psql, database) {
  const state = { role: null, user: null, aal: null };
  const context = () => [
    "set statement_timeout='20000ms';",
    state.role ? `set role ${state.role};` : "",
    state.user ? `set request.jwt.claim.sub=${sqlLiteral(state.user)};` : "",
    state.aal ? `set request.jwt.claim.aal=${sqlLiteral(state.aal)};` : "",
  ].join("\n");
  const record = (sql) => {
    for (const part of sql.split(";")) {
      const command = part.trim();
      if (/^reset\s+role$/i.test(command)) state.role = null;
      const role = command.match(/^set\s+role\s+(\w+)$/i);
      if (role) state.role = role[1];
      const actor = command.match(/^set\s+request\.jwt\.claim\.sub\s*=\s*'([^']+)'$/i);
      if (actor) state.user = actor[1];
      const aal = command.match(/^set\s+request\.jwt\.claim\.aal\s*=\s*'([^']+)'$/i);
      if (aal) state.aal = aal[1];
    }
  };
  return {
    exec: async (sql) => {
      psql(database, context() + "\n" + sql);
      record(sql);
    },
    query: async (sql, params = []) => {
      if (sql.startsWith("select set_config('request.jwt.claim.sub',")) {
        const [user, aal] = params;
        state.user = user || null;
        state.aal = aal || null;
        return { rows: [] };
      }
      const statement = substitute(sql.trim().replace(/;\s*$/, ""), params);
      const isSelect = /^(select|with)\b/i.test(statement);
      const isReturning = /\breturning\b/i.test(statement);
      const wrapped = isSelect
        ? `select row_to_json(fixture_row)::text from (${statement}) fixture_row`
        : isReturning
          ? `with fixture_changed as (${statement}) select row_to_json(fixture_changed)::text from fixture_changed`
          : statement;
      const result = psql(database, context() + "\n" + wrapped);
      if (!isSelect && !isReturning) return { rows: [] };
      const rows = result.split("\n").filter(Boolean).map((line) => JSON.parse(line));
      return { rows };
    },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = `crecy_b4_lifecycle_${randomBytes(6).toString("hex")}`;
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const db = fixtureAdapter(psql, database);
  if (process.argv.includes("--expiry-reissue")) {
    const signing = await validateFirstTimeAgreementSigning(db, {
      assert, expectDatabaseError, professional: true, jointFirstTime: true, assertExpiredReissue: true,
    });
    console.log(JSON.stringify({ postgres, migrations, ...signing }));
    return;
  }
  const createOrganizationAsServer = async (_db, actorId, argsSql, { aal } = {}) => {
    await db.exec("reset role; set role service_role");
    const result = await db.query(
      `select public.create_organization_as_actor('${actorId}',${argsSql}) as result`,
    );
    await db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${actorId}'`);
    if (aal) await db.exec(`set request.jwt.claim.aal='${aal}'`);
    return result;
  };
  const tour = await validateRentalTour(db, {
    assert, expectDatabaseError, createOrganizationAsServer, useCurrentSchema: true,
  });
  const lifecycle = await validateRentalApplicationLifecycle(db, {
    assert, expectDatabaseError, useCurrentSchema: true,
    runFullPostgresRaces: ({ db, listing, day }) =>
      validateRentalApplicationFullRaces(db, { database, connect, listing, day }),
    runFullPostgresActivationRace: ({ db, application, setupId, setupRevision }) =>
      validateApplicationActivationVersusClose(db, { database, connect, application, setupId, setupRevision }),
  });
  const signing = await validateFirstTimeAgreementSigning(db, {
    assert, expectDatabaseError, professional: true, delegatedPreparation: true, assertSourceReview: true,
  });
  assert(lifecycle.fullLeaseConversion && lifecycle.samePropertyActorDraftIsolation
    && lifecycle.realPostgresPreparationAndClosureRaces
    && lifecycle.realPostgresDistinctApplicantPreparationRace
    && lifecycle.realPostgresNetworkBudgetRace
    && lifecycle.realPostgresActivationCloseRace,
    "Full-schema PostgreSQL B4 lifecycle or multi-session races missing assertions.");
  assert(signing.exactApplicationSourceReview && signing.persistentExecutedReceipt,
    "The exact application source review and durable executed receipt were not verified.");
  console.log(JSON.stringify({
    isolatedFullPostgresApplicationLifecycle: true,
    postgres, migrations, fixtureTour: Boolean(tour),
    signedTenancyConversion: lifecycle.fullLeaseConversion,
    crossActorLeaseSetupDenied: lifecycle.samePropertyActorDraftIsolation,
    fullSchemaPreparationAndClosureRaces: lifecycle.realPostgresPreparationAndClosureRaces,
    fullSchemaDistinctApplicantPreparationRace: lifecycle.realPostgresDistinctApplicantPreparationRace,
    fullSchemaCrossListingNetworkRace: lifecycle.realPostgresNetworkBudgetRace,
    fullSchemaActivationCloseRace: lifecycle.realPostgresActivationCloseRace,
    exactApplicationSourceReview: signing.exactApplicationSourceReview,
    // Database concurrency is certified by the explicit multi-session fixtures above.
    // HTTP routing and production-domain attachment are verified by separate gates.
    concurrencyCertified: true,
  }));
});
