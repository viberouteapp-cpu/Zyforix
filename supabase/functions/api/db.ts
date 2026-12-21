// Postgres access (postgres.js). BIGINT and NUMERIC come back as strings on purpose:
// web-account ids exceed JavaScript's safe-integer range and money needs exact decimals.
import postgres from "npm:postgres@3";
import { Decimal } from "npm:decimal.js@10";
import { config } from "./config.ts";

export type Tx = postgres.TransactionSql;

let _sql: postgres.Sql | null = null;

export function sql(): postgres.Sql {
  if (!_sql) {
    const local = /localhost|127\.0\.0\.1|host=\//.test(config.DATABASE_URL);
    _sql = postgres(config.DATABASE_URL, {
      max: 4,
      prepare: false,                       // works with Supabase's transaction pooler too
      ssl: local ? false : "require",
      idle_timeout: 20,
      types: {
        // keep DATE as 'YYYY-MM-DD'
        date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
      },
      onnotice: () => {},
      connection: { TimeZone: "UTC" },   // TIMESTAMP columns are UTC
    });
  }
  return _sql;
}

/** One transaction; rolls back on any thrown error. */
export function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  return sql().begin(fn) as Promise<T>;
}

export class GameError extends Error {
  constructor(msg: string, public status = 400) { super(msg); }
}

export const D = (x: Decimal.Value) => new Decimal(x);
export const q18 = (x: Decimal.Value) => new Decimal(x).toDecimalPlaces(18, Decimal.ROUND_DOWN);
export const q4 = (x: Decimal.Value) => new Decimal(x).toDecimalPlaces(4, Decimal.ROUND_DOWN);
/** For JSON responses: numbers for display (same as the Python API's float encoding). */
export const num = (x: unknown) => (x === null || x === undefined ? x : Number(x));
export const iso = (d: Date | string | null | undefined) =>
  d ? (d instanceof Date ? d : new Date(d)).toISOString() : null;
export { Decimal };
