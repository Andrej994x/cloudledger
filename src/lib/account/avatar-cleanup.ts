/** The parts of a Storage bucket client the cleanup uses (user-scoped or service role). */
export interface AvatarBucket {
  list(
    folder: string,
    options: { limit: number },
  ): Promise<{ data: { name: string }[] | null; error: unknown }>;
  remove(paths: string[]): Promise<{ data: unknown[] | null; error: unknown }>;
}

/**
 * Removes every object in `userId`'s picture folder, a page of 100 at a time, until the folder
 * is empty (A04-002). Returns false when a page cannot be listed or removed, or when a removal
 * makes no progress, so the caller can report the failure and the user can try again.
 */
export async function removeAllAvatars(bucket: AvatarBucket, userId: string): Promise<boolean> {
  for (let page = 0; page < 1000; page++) {
    const { data, error } = await bucket.list(userId, { limit: 100 });
    if (error || !data) return false;
    if (data.length === 0) return true;
    const removed = await bucket.remove(data.map((f) => `${userId}/${f.name}`));
    if (removed.error || !removed.data?.length) return false;
  }
  return false;
}

/** The orphan list and removal the worker uses (service role). */
export interface OrphanSource {
  orphans(): Promise<{ data: string[] | null; error: unknown }>;
  remove(paths: string[]): Promise<{ error: unknown }>;
}

/**
 * Removes orphaned picture objects (no profile points at them and they are past the upload
 * grace period) in batches of 100. Returns how many were removed and whether a step failed;
 * the next maintenance run retries whatever is left (OD-10).
 */
export async function sweepOrphanAvatars(
  source: OrphanSource,
): Promise<{ removed: number; failed: boolean }> {
  let removed = 0;
  for (let round = 0; round < 100; round++) {
    const { data, error } = await source.orphans();
    if (error || !data) return { removed, failed: true };
    const paths = data;
    if (paths.length === 0) return { removed, failed: false };
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const res = await source.remove(batch);
      if (res.error) return { removed, failed: true };
      removed += batch.length;
    }
  }
  return { removed, failed: false };
}
