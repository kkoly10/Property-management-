import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";

const root = resolve(import.meta.dirname, "..");
const postgresEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG")));
const binary = (name) => process.env.CRECY_TEST_POSTGRES_BIN
  ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, name)
  : name;

export async function withLocalPostgres(run) {
  const directory = realpathSync(mkdtempSync(resolve(tmpdir(), "crecy-qualification-")));
  const data = resolve(directory, "data");
  const log = resolve(directory, "postgres.log");
  const socketDirectory = `"${directory.replaceAll('"', '""')}"`.replaceAll("\\", "\\\\").replaceAll("'", "''");
  const args = (database) => [
    "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
    "-h", directory, "-p", "5432", "-U", "postgres", "-d", database,
  ];
  const execute = (name, args, options = {}) => {
    try {
      return execFileSync(binary(name), args, {
        encoding: "utf8", env: postgresEnv, timeout: 45_000,
        maxBuffer: 6 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], ...options,
      }).trim();
    } catch (error) {
      throw new Error(`Disposable PostgreSQL ${name} failed: ${String(error.stderr || error.message).trim()}`,
        { cause: error });
    }
  };
  const psql = (database, sql, { script = false } = {}) => script
    ? execute("psql", [...args(database), "-f", "-"], { input: sql, stdio: ["pipe", "pipe", "pipe"] })
    : execute("psql", [...args(database), "-c", sql]);
  const connect = (database) =>
    spawn(binary("psql"), args(database), { env: postgresEnv, stdio: ["pipe", "pipe", "pipe"] });

  try {
    execute("initdb", ["-D", data, "--locale=C", "--encoding=UTF8", "--username=postgres",
      "--auth-local=trust", "--auth-host=reject"]);
    writeFileSync(resolve(data, "postgresql.auto.conf"), [
      "listen_addresses = ''",
      `unix_socket_directories = '${socketDirectory}'`,
      "unix_socket_permissions = 0700",
      "port = 5432",
      "",
    ].join("\n"));
    try {
      execute("pg_ctl", ["-D", data, "-l", log, "-w", "-t", "20", "start"]);
    } catch (error) {
      const detail = existsSync(log) ? readFileSync(log, "utf8").trim() : "";
      throw new Error([error.message, detail].filter(Boolean).join("\n"), { cause: error });
    }
    const location = psql("postgres", "show data_directory");
    if (location !== data) throw new Error("Refusing qualification outside the disposable PostgreSQL cluster.");
    const postgres = psql("postgres", "show server_version");
    if (!postgres.startsWith("17.")) throw new Error(`Qualification requires PostgreSQL 17. Found ${postgres}.`);
    return await run({ psql, connect, postgres });
  } finally {
    if (existsSync(resolve(data, "postmaster.pid"))) {
      execute("pg_ctl", ["-D", data, "-m", "fast", "-w", "-t", "20", "stop"]);
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

export function replayCurrentSchema(psql, database, { beforeContract, phase } = {}) {
  const { selected, counts, sha256 } = schemaMigrationPlan(phase);
  const source = readFileSync(resolve(root, "scripts/validate-schema.mjs"), "utf8");
  const prelude = source.match(/async function prepareSupabasePrelude\(db\) \{\s*await db\.exec\(`([\s\S]*?)`\);\s*\}/)?.[1];
  if (!prelude) throw new Error("Canonical Supabase test prelude not found.");
  psql(database, "create extension if not exists citext; create extension if not exists pgcrypto");
  psql(database, prelude);

  for (const { directory, file, sql } of selected) {
    try {
      if (directory === "migrations-contract") beforeContract?.(file);
      psql(database, sql, { script: true });
    } catch (error) {
      throw new Error(`${directory}/${file}: ${error.message}`, { cause: error });
    }
  }
  return { counts, sha256 };
}
