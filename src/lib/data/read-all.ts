/**
 * Complete reads through the Supabase Data API (F-502, F-531).
 *
 * PostgREST returns at most `max_rows` rows per request (`supabase/config.toml`: 1,000, the
 * Supabase default) and silently drops the rest; a larger `.limit()` does not lift that cap.
 * Every read that must be complete therefore pages with `range()` over a **total order** (the
 * query must end with a unique sort key) until a page comes back short.
 *
 * Deployment requirement: the Data API `max_rows` must be at least {@link DATA_API_PAGE};
 * a lower cap would make the first page look final. `tests/unit/read-all.test.ts` checks the
 * local configuration.
 */
export const DATA_API_PAGE = 1000;

/** Hard bound for one complete read: beyond it the read fails instead of truncating. */
export const MAX_COMPLETE_ROWS = 250_000;

export class ResultTooLargeError extends Error {
  constructor(readonly what: string) {
    super(`${what}: more than ${MAX_COMPLETE_ROWS.toLocaleString("en")} rows; narrow the filters`);
  }
}

type PageResult<T> = { data: T[] | null; error: { message: string; code?: string } | null };

/**
 * Reads every row of `page(from, to)`. `onError` turns a database error into the caller's
 * error type (it must throw). The page callback must apply a total order.
 */
export async function readAll<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<PageResult<T>>,
  onError: (error: { message: string; code?: string }) => never,
  max = MAX_COMPLETE_ROWS,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += DATA_API_PAGE) {
    const res = await page(from, from + DATA_API_PAGE - 1);
    if (res.error) onError(res.error);
    const rows = res.data ?? [];
    out.push(...rows);
    if (rows.length < DATA_API_PAGE) return out;
    if (out.length >= max) throw new ResultTooLargeError(what);
  }
}

export class ListChangedError extends Error {
  constructor(readonly what: string) {
    super(`${what}: the list changed while it was read. Try again.`);
  }
}

/**
 * `readAll` for the lists people keep themselves (clients, projects, access of members): every
 * page repeats the last row of the page before. A row added or removed in between moves it, and
 * the list is read again instead of being shown, or saved, with a row missing.
 *
 * Changes that cancel each other out before that row leave it in its place, and with it every row
 * after it: such a list is the one from the moment its earlier page was read. Only a row that
 * changes its place in the order itself can be missed, so what is saved is read in order of its id.
 */
export async function readSteady<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<PageResult<T>>,
  onError: (error: { message: string; code?: string }) => never,
): Promise<T[]> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const out: T[] = [];
    for (let from = 0; ; from += DATA_API_PAGE - 1) {
      const res = await page(from, from + DATA_API_PAGE - 1);
      if (res.error) onError(res.error);
      const rows = res.data ?? [];
      if (from > 0 && (!rows.length || !sameRow(rows[0]!, out.at(-1)!))) break;
      out.push(...(from > 0 ? rows.slice(1) : rows));
      if (rows.length < DATA_API_PAGE) return out;
      if (out.length >= MAX_COMPLETE_ROWS) throw new ResultTooLargeError(what);
    }
  }
  throw new ListChangedError(what);
}

const sameRow = (a: unknown, b: unknown): boolean => {
  const id = (x: unknown) => (x as { id?: unknown } | null)?.id;
  return id(a) !== undefined ? id(a) === id(b) : JSON.stringify(a) === JSON.stringify(b);
};
