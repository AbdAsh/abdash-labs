import * as duckdb from '@duckdb/duckdb-wasm'
import { assertSupportedType } from './columnTypes'
import { quoteIdent } from './profile'
import type { ColumnInfo, QueryResult } from './types'

/**
 * DuckDB-WASM in a worker. This module is the only thing in the app that touches
 * the engine, and the engine is the only thing that ever sees a row.
 */

export const DEFAULT_TIMEOUT_MS = 10_000

/** Rows kept for display. A pathological cross join must not freeze the tab. */
export const MAX_RESULT_ROWS = 5_000

/**
 * The largest file we will try to load.
 *
 * There is no server to hand a big file to, which is the point of the product and
 * also its ceiling: the bytes are copied into the JS heap, copied again into the
 * WASM heap, and then materialised as a columnar table beside them. WebAssembly
 * is 32-bit, so the whole budget is a couple of gigabytes shared with the page.
 * A 200 MB CSV does not fail politely at any of those steps — it takes the tab
 * down. Refusing it with a sentence is strictly better than an unexplained crash.
 */
export const MAX_FILE_BYTES = 100 * 1024 * 1024

export class QueryTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The query took longer than ${Math.round(timeoutMs / 1000)}s and was cancelled.`)
    this.name = 'QueryTimeoutError'
  }
}

export class FileTooLargeError extends Error {
  constructor(bytes: number) {
    const mb = (n: number) => Math.round(n / (1024 * 1024))
    super(
      `That file is about ${mb(bytes)} MB. AskSheet loads the whole sheet into this browser tab, ` +
        `so it stops at ${mb(MAX_FILE_BYTES)} MB — beyond that the tab runs out of memory and dies ` +
        'without an explanation. Filter the export, drop unused columns, or split it and try again.',
    )
    this.name = 'FileTooLargeError'
  }
}

export class EngineUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      'The DuckDB engine could not start. It is downloaded from jsDelivr on first use, so this ' +
        'is usually an offline tab, a blocked CDN, or a content blocker. Reload with the network ' +
        `available. (${cause instanceof Error ? cause.message : String(cause)})`,
    )
    this.name = 'EngineUnavailableError'
  }
}

/**
 * Why this browser cannot run AskSheet, or null when it can.
 *
 * Checked before the dropzone is offered rather than after a file is dropped: the
 * whole application is a WASM database, so "your browser is too old" is a
 * different conversation from "your CSV is malformed", and running the feature
 * detection late makes the first look like the second.
 */
export function unsupportedReason(): string | null {
  if (typeof WebAssembly === 'undefined' || typeof WebAssembly.instantiate !== 'function') {
    return 'This browser has no WebAssembly support, and AskSheet is a WebAssembly database. Recent Chrome, Edge, Firefox or Safari will work.'
  }
  if (typeof Worker === 'undefined') {
    return 'This browser blocks Web Workers, which is where the database runs. Check for a content blocker, or try a different browser.'
  }
  if (typeof Blob === 'undefined' || typeof URL?.createObjectURL !== 'function') {
    return 'This browser cannot create the object URL the database worker is loaded from. Try recent Chrome, Edge, Firefox or Safari.'
  }
  if (typeof BigInt === 'undefined') {
    return 'This browser has no BigInt support, which DuckDB needs for 64-bit columns. Try recent Chrome, Edge, Firefox or Safari.'
  }
  return null
}

let db: duckdb.AsyncDuckDB | null = null
let booting: Promise<void> | null = null

/**
 * Selects the single-threaded bundle deliberately.
 *
 * `selectBundle` only picks the COI (multi-threaded) build when the page is
 * cross-origin isolated, which needs COOP/COEP headers on this path. We start
 * without that constraint — it would be a header rule shared with six sibling
 * apps — and only add it if profiling shows the 50k-row target is missed.
 *
 * The worker is loaded through a blob shim rather than straight from the CDN
 * URL: a classic worker script must be same-origin, and `bundle.mainWorker`
 * points at jsDelivr.
 */
export async function initDuck(): Promise<void> {
  if (db) return
  if (booting) return booting

  const reason = unsupportedReason()
  if (reason) throw new Error(reason)

  booting = (async () => {
    try {
      const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles())
      const shim = URL.createObjectURL(
        new Blob([`importScripts("${bundle.mainWorker!}");`], { type: 'text/javascript' }),
      )
      try {
        const worker = new Worker(shim)
        const instance = new duckdb.AsyncDuckDB(
          new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING),
          worker,
        )
        await instance.instantiate(bundle.mainModule, bundle.pthreadWorker)
        db = instance
      } finally {
        URL.revokeObjectURL(shim)
      }
    } catch (error) {
      // A CDN fetch that fails reads as "this file could not be read" everywhere
      // downstream, which sends the user off to fix a CSV that is perfectly fine.
      throw error instanceof EngineUnavailableError ? error : new EngineUnavailableError(error)
    }
  })()

  try {
    await booting
  } finally {
    booting = null
  }
}

/** True once the engine is up. The first load pays for a WASM download; the UI
 *  says so rather than showing the same spinner for one second and for twenty. */
export function isEngineReady(): boolean {
  return db !== null
}

/** Tears the database down. Used between tests and when the user loads a new file. */
export async function resetDuck(): Promise<void> {
  if (!db) return
  const instance = db
  db = null
  await instance.terminate()
}

function requireDb(): duckdb.AsyncDuckDB {
  if (!db) throw new Error('DuckDB is not running yet. Call initDuck() first.')
  return db
}

/**
 * The Arrow column types whose values do not mean what they look like.
 *
 * The numbers are Arrow's own (its `Type` enum, which mirrors the file format).
 * They are spelled out here because `apache-arrow` arrives through DuckDB-WASM
 * and is not a dependency this app declares.
 */
const ARROW_DECIMAL = 7
const ARROW_DATE = 8
const ARROW_TIME = 9
const ARROW_TIMESTAMP = 10

/** The parts of an Arrow `DataType` that decide how a value is read. */
interface ArrowType {
  typeId?: number
  /** Decimals: how many of the digits sit after the point. */
  scale?: number
  /** Times: 0 seconds, 1 milliseconds, 2 microseconds, 3 nanoseconds. */
  unit?: number
  /** Timestamps: set when the column is `TIMESTAMP WITH TIME ZONE`. */
  timezone?: string | null
}

/**
 * A decimal as a number, or as its exact text when a number cannot hold it.
 *
 * Arrow stores a decimal as its digits with the point taken out, and the point's
 * position in the column type: 1200.5000 in a `DECIMAL(18,4)` arrives as
 * 12005000. DuckDB also answers `SUM` over whole numbers with a 128-bit integer,
 * which reaches here as a decimal with no digits after the point, so the commonest
 * aggregate there is came back as text.
 */
function decimalValue(value: unknown, scale: number): number | string {
  const digits = String(value)
  const negative = digits.startsWith('-')
  const body = negative ? digits.slice(1) : digits
  if (!/^\d+$/.test(body)) return digits

  const padded = body.padStart(scale + 1, '0')
  const text =
    (negative ? '-' : '') +
    (scale > 0 ? `${padded.slice(0, -scale)}.${padded.slice(-scale)}` : body)
  // A double carries fifteen significant digits exactly. Past that the text is
  // the truth and a number would be a rounding of it.
  return body.replace(/^0+/, '').length <= 15 ? Number(text) : text
}

/** Seconds, milliseconds, microseconds or nanoseconds since midnight, as a clock time. */
function timeOfDay(value: number | bigint, unit: number): string {
  const perSecond = [1n, 1_000n, 1_000_000n, 1_000_000_000n][unit] ?? 1_000_000n
  const total = BigInt(value)
  const seconds = total / perSecond
  const pad = (n: bigint) => String(n).padStart(2, '0')
  const clock = `${pad(seconds / 3600n)}:${pad((seconds / 60n) % 60n)}:${pad(seconds % 60n)}`
  const fraction = total % perSecond
  if (fraction === 0n) return clock
  const width = String(perSecond).length - 1
  return `${clock}.${String(fraction).padStart(width, '0').replace(/0+$/, '')}`
}

/**
 * Turns one cell into something a table, a chart and a CSV file can all show.
 *
 * It needs the column's type, not only the value. Arrow hands a date over as a
 * count of milliseconds, a time of day as a count of microseconds and a decimal
 * as bare digits; read without the type, a date was shown as 1736812800000, a
 * `SUM` of whole numbers as the text "7" (quotes included, which also emptied
 * any chart of it), and 1200.5 as 12005000.
 *
 * BigInt and nested values are flattened for the older reason: neither survives
 * `JSON.stringify` or a React render.
 */
function normalize(value: unknown, type?: ArrowType): unknown {
  if (value === null || value === undefined) return value

  switch (type?.typeId) {
    case ARROW_DECIMAL:
      return decimalValue(value, type.scale ?? 0)
    case ARROW_DATE:
      if (typeof value === 'number') return new Date(value).toISOString().slice(0, 10)
      break
    case ARROW_TIMESTAMP:
      if (typeof value === 'number') {
        const iso = new Date(value).toISOString()
        // A plain TIMESTAMP has no zone, so it is shown as the wall clock it is.
        // Only a column that carries a zone keeps the Z.
        return type.timezone ? iso : iso.slice(0, -1).replace(/\.000$/, '')
      }
      break
    case ARROW_TIME:
      if (typeof value === 'number' || typeof value === 'bigint') {
        return timeOfDay(value, type.unit ?? 2)
      }
      break
  }

  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString()
  }
  // Fifteen significant digits is what a double holds exactly; the sixteenth and
  // seventeenth are how 46258.24 turns up as 46258.23999999999 after a SUM.
  if (typeof value === 'number' && Number.isFinite(value) && !Number.isInteger(value)) {
    return Number(value.toPrecision(15))
  }
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Uint8Array) return `<${value.byteLength} bytes>`
  if (typeof value === 'object') {
    try {
      return JSON.parse(JSON.stringify(value)) as unknown
    } catch {
      return String(value)
    }
  }
  return value
}

/**
 * Prepares a statement for the row-cap wrapper.
 *
 * Two things the planner does routinely used to defeat it. A trailing semicolon
 * is legal — `assertSingleSelect` allows exactly one — but inside
 * `select * from (…) limit N` it is a parser error, so a perfectly good query
 * died and burned the repair round-trip. And a leading `-- comment`, which models
 * emit constantly, made the statement look unwrappable, so the LIMIT was never
 * pushed down and DuckDB materialised the entire result before JavaScript trimmed
 * it. Both are stripped here rather than in the validator, which is deliberately
 * about safety and not about shape.
 */
function stripForWrapping(sql: string): string {
  let out = sql.trim()
  // Leading comments and blank lines, repeatedly: `-- a\n/* b */\nselect …`.
  for (;;) {
    const before = out
    out = out.replace(/^--[^\n]*\n?/, '').replace(/^\/\*[\s\S]*?\*\//, '').trimStart()
    if (out === before) break
  }
  return out.replace(/;\s*$/, '').trimEnd()
}

/** True for statements a `select * from (...) limit N` wrapper can safely enclose. */
function isWrappable(sql: string): boolean {
  return /^(select|with)\b/i.test(sql)
}

export async function registerCsv(
  file: File | string,
  tableName = 'data',
): Promise<ColumnInfo[]> {
  if (typeof file !== 'string' && file.size > MAX_FILE_BYTES) {
    // Before initDuck: there is no point downloading 10 MB of engine to refuse.
    throw new FileTooLargeError(file.size)
  }

  await initDuck()
  const instance = requireDb()
  const virtualPath = `${tableName}.csv`
  const ident = quoteIdent(tableName)

  // A second upload must not read the first file's bytes.
  try {
    await instance.dropFile(virtualPath)
  } catch {
    /* nothing registered under that name yet */
  }

  if (typeof file === 'string') {
    await instance.registerFileText(virtualPath, file)
  } else {
    await instance.registerFileBuffer(virtualPath, new Uint8Array(await file.arrayBuffer()))
  }

  const conn = await instance.connect()
  try {
    // SAMPLE_SIZE=-1 scans the whole file for type inference. A 50k-row CSV whose
    // last thousand rows switch a column to text is exactly the case that makes
    // sampled inference produce a confusing wrong answer.
    await conn.query(
      `create or replace table ${ident} as
       select * from read_csv_auto('${virtualPath}', SAMPLE_SIZE=-1, ALL_VARCHAR=false)`,
    )
    const described = await conn.query(`describe ${ident}`)
    return described.toArray().map((row) => {
      const record = row as unknown as Record<string, unknown>
      return { name: String(record.column_name), type: String(record.column_type) }
    })
  } finally {
    await conn.close()
  }
}

/**
 * Runs one statement with a wall-clock timeout and a display row cap.
 *
 * `Promise.race` alone would leave the worker grinding after the UI gave up, so
 * the pending query is cancelled and the connection closed on timeout.
 */
export async function runQuery(
  sql: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRows = MAX_RESULT_ROWS,
): Promise<QueryResult> {
  await initDuck()
  const instance = requireDb()
  const conn = await instance.connect()

  const bare = stripForWrapping(sql)
  const capped =
    isWrappable(bare) && maxRows > 0 ? `select * from (\n${bare}\n) limit ${maxRows + 1}` : sql

  let timer: ReturnType<typeof setTimeout> | undefined
  const started = performance.now()

  try {
    const table = await Promise.race([
      conn.query(capped),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          // `cancelSent` reaches into the worker; without it `Promise.race` would
          // resolve the UI while DuckDB kept churning on a dead query.
          void conn.cancelSent().catch(() => undefined)
          reject(new QueryTimeoutError(timeoutMs))
        }, timeoutMs)
      }),
    ])

    const fields = table.schema.fields
    const columns: ColumnInfo[] = fields.map((field) => ({
      name: field.name,
      type: String(field.type),
    }))
    const all = table.toArray().map((row) => {
      const record = row as unknown as Record<string, unknown>
      return fields.map((field) => normalize(record[field.name], field.type as ArrowType))
    })
    const truncated = maxRows > 0 && all.length > maxRows

    return {
      columns,
      rows: truncated ? all.slice(0, maxRows) : all,
      elapsedMs: Math.round(performance.now() - started),
      truncated,
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    await conn.close().catch(() => undefined)
  }
}

/**
 * Re-types one column in place.
 *
 * `try_cast` rather than `cast`: a single unparseable cell should become NULL,
 * not abort the whole correction and leave the user stuck with a wrong type.
 * The rebuild goes via a scratch table because replacing a table while selecting
 * from it is not something to rely on.
 */
export async function overrideColumnType(
  table: string,
  column: string,
  type: string,
): Promise<void> {
  const safeType = assertSupportedType(type)
  await initDuck()
  const conn = await requireDb().connect()
  const ident = quoteIdent(table)
  const col = quoteIdent(column)
  const scratch = quoteIdent(`${table}__recast`)

  try {
    await conn.query(
      `create or replace table ${scratch} as
       select * replace (try_cast(${col} as ${safeType}) as ${col}) from ${ident}`,
    )
    await conn.query(`drop table ${ident}`)
    await conn.query(`alter table ${scratch} rename to ${quoteIdent(table)}`)
  } finally {
    await conn.close()
  }
}

/**
 * Test seam. The CDN + blob-worker bootstrap above cannot run under Node, so the
 * integration test builds a Node-flavoured database and hands it in here; every
 * other function in this module is then exercised for real.
 */
export function attachDuck(instance: duckdb.AsyncDuckDB | null): void {
  db = instance
}
