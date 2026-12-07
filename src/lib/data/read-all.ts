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
