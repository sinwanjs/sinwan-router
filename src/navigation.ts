/**
 * Sinwan Router — runs the guards and loaders of one navigation.
 */

import { isAnswer } from "./answers.ts";
import { routeIdentity } from "./outlet.ts";
import type {
  MatchedRoute,
  RouteContext,
  RouteDefinition,
  RouteNotFound,
  RouteOutcome,
  RouteRedirect,
  RouteResult,
} from "./types.ts";

/** What is known about one matched route of the page on the screen. */
export interface RouteEntry {
  readonly route: RouteDefinition;
  readonly identity: string;
  /** The query its loader read, or `null` when it did not look at the query. */
  readonly query: string | null;
  readonly result: RouteResult;
}

/** The address a navigation goes to. */
export interface Destination {
  /** From the top route to the deepest one. */
  readonly chain: readonly MatchedRoute[];
  readonly searchParams: URLSearchParams;
}

/** The end of a run: what each route has, or another address. `null` when it was aborted between two guards. */
export type RunResult = readonly RouteEntry[] | RouteRedirect | null;

const NO_DATA: RouteResult = { status: "ready", data: undefined };

/** Names of the parameters in a pattern, as `params` has them. */
function paramNames(pattern: string): ReadonlySet<string> {
  return new Set(
    pattern
      .split("/")
      .filter((part) => part.startsWith(":") || part.startsWith("*"))
      .map((part) => part.slice(1) || "_wildcard"),
  );
}

function ownParams({ matchedPath, params }: MatchedRoute): Record<string, string> {
  const names = paramNames(matchedPath);
  return Object.fromEntries(Object.entries(params).filter(([name]) => names.has(name)));
}

/** The entry of the page before, when this route shows the same and its loader read nothing that changed. */
function reusable(
  match: MatchedRoute,
  before: RouteEntry | undefined,
  query: string,
): RouteEntry | null {
  return before &&
    before.route === match.route &&
    before.identity === routeIdentity(match) &&
    before.result.status === "ready" &&
    (before.query === null || before.query === query)
    ? before
    : null;
}

/** Whether a navigation has to wait: a guard always runs, a loader only for something new. */
export function mustRun(
  { chain, searchParams }: Destination,
  before: readonly RouteEntry[],
): boolean {
  return chain.some(
    (match, depth) =>
      match.route.guard !== undefined ||
      (match.route.loader !== undefined &&
        !reusable(match, before[depth], searchParams.toString())),
  );
}

/** The entries of a page that has nothing to wait for. */
export function settledEntries(
  { chain, searchParams }: Destination,
  before: readonly RouteEntry[],
): readonly RouteEntry[] {
  return chain.map(
    (match, depth) =>
      reusable(match, before[depth], searchParams.toString()) ?? {
        route: match.route,
        identity: routeIdentity(match),
        query: null,
        result: NO_DATA,
      },
  );
}

/** Runs a guard or loader. An answer can be returned or thrown; anything else that is thrown is an error. */
async function settle(
  run: () => unknown,
): Promise<RouteResult | RouteRedirect> {
  const read = (value: RouteRedirect | RouteNotFound): RouteResult | RouteRedirect =>
    value.answer === "redirect" ? value : { status: "not-found" };
  try {
    const value = await run();
    return isAnswer(value) ? read(value) : { status: "ready", data: value };
  } catch (error) {
    return isAnswer(error) ? read(error) : { status: "error", error };
  }
}

const isRedirect = (found: RouteResult | RouteRedirect): found is RouteRedirect =>
  "answer" in found;

/**
 * Runs the guards from the parent down, then every loader that is needed, all
 * at once. The first redirect ends the run. A route that has no page, or whose
 * guard or loader fails, ends the chain there: its children are not loaded.
 */
export async function runRoutes(
  destination: Destination,
  before: readonly RouteEntry[],
  signal: AbortSignal,
): Promise<RunResult> {
  const { chain, searchParams } = destination;
  const query = searchParams.toString();
  const context = (match: MatchedRoute, onQuery: () => void): RouteContext => ({
    path: match.path,
    params: ownParams(match),
    get searchParams() {
      onQuery();
      return searchParams;
    },
    signal,
  });

  const open: MatchedRoute[] = [];
  const closed: RouteEntry[] = [];
  for (const match of chain) {
    const { guard } = match.route;
    if (guard) {
      const found = await settle(() => guard(context(match, () => {})));
      if (signal.aborted) return null;
      if (isRedirect(found)) return found;
      if (found.status !== "ready") {
        closed.push({
          route: match.route,
          identity: routeIdentity(match),
          query: null,
          result: found,
        });
        break;
      }
    }
    open.push(match);
  }

  return new Promise((resolve) => {
    const load = async (match: MatchedRoute, depth: number): Promise<RouteEntry> => {
      const { route } = match;
      const { loader } = route;
      const known = reusable(match, before[depth], query);
      if (known) return known;
      let read: string | null = null;
      const found = loader
        ? await settle(() => loader(context(match, () => void (read = query))))
        : NO_DATA;
      if (!isRedirect(found))
        return { route, identity: routeIdentity(match), query: read, result: found };
      resolve(found);
      return { route, identity: routeIdentity(match), query: null, result: NO_DATA };
    };
    void Promise.all(open.map(load)).then((entries) => resolve([...entries, ...closed]));
  });
}

/** How a page ended: the first route from the top that has no page or an error decides. */
export function outcomeOf(entries: readonly RouteEntry[]): RouteOutcome {
  for (const { result } of entries) {
    if (result.status === "not-found") return { type: "not-found" };
    if (result.status === "error") return { type: "error", error: result.error };
  }
  return entries.length === 0 ? { type: "not-found" } : { type: "ready" };
}
