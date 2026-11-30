import { AsyncLocalStorage } from "node:async_hooks";

/**
 * "Ask RingLogix again, don't answer from the cache."
 *
 * Reads go through a three-minute memo (lib/server-cache.ts), which is the
 * right default: a page load touches half a dozen objects and nobody wants
 * six round trips to a PBX for data that changes a few times a day.
 *
 * A page that is polling for changes wants the opposite. Without this, a
 * screen refreshing every thirty seconds spends five of every six polls
 * re-rendering the same cached payload and shows a change up to three
 * minutes after it happened - which is not "live" in any sense a person
 * would accept.
 *
 * Threading a `fresh` flag down through twenty-five getters into pbxApi
 * would have meant touching every signature in lib/ringlogix.ts and every
 * caller of them. This carries it out of band instead: the route wraps its
 * handler, and pbxApi - however deep below - asks whether this particular
 * request wanted fresh data. AsyncLocalStorage keeps that per-request, so
 * two users polling different domains at the same time cannot read each
 * other's flag the way a module-level boolean would let them.
 *
 * Node only (`node:async_hooks`); every RingLogix route runs on nodejs.
 */
const store = new AsyncLocalStorage<boolean>();

export function runFresh<T>(fresh: boolean, fn: () => Promise<T>): Promise<T> {
  return fresh ? store.run(true, fn) : fn();
}

export function isFreshRequest(): boolean {
  return store.getStore() === true;
}

/**
 * Reads the flag off the query string. Deliberately opt-in: a link somebody
 * pastes, or a tab left open on a page that does not poll, keeps getting
 * the cheap cached answer.
 */
export function wantsFresh(req: { nextUrl: URL }): boolean {
  const v = req.nextUrl.searchParams.get("fresh");
  return v === "1" || v === "true";
}
