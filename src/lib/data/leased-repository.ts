import type { EstateRepository } from "./repository";

/** A request that was still running, or started, after the access it began with was taken away. */
export class AccessChangedError extends Error {
  constructor() {
    super("Your access changed while this was running.");
    this.name = "AccessChangedError";
  }
}

/** Ends when the access that the repository was created for ends. */
export interface Lease {
  ended: boolean;
}

/**
 * A repository that answers only while its lease lasts. Pages, exports and reports that were
 * still loading when access changed get an error instead of the data, wherever they ask from.
 * `onFailure` hears of every failed request: a refusal can mean that access has changed.
 */
export function leasedRepository(
  repository: EstateRepository,
  lease: Lease,
  onFailure: () => void,
): EstateRepository {
  const wrapped = new Map<PropertyKey, unknown>();
  return new Proxy(repository, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      if (!wrapped.has(name))
        wrapped.set(name, async (...args: unknown[]) => {
          if (lease.ended) throw new AccessChangedError();
          try {
            const result: unknown = await Reflect.apply(value, target, args);
            if (lease.ended) throw new AccessChangedError();
            return result;
          } catch (error) {
            if (lease.ended) throw new AccessChangedError();
            onFailure();
            throw error;
          }
        });
      return wrapped.get(name);
    },
  });
}
