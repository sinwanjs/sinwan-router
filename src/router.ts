/**
 * Sinwan Router — Core Router
 *
 * Manages route state, navigation, and matching using Sinwan's reactivity.
 * Uses a radix tree for O(depth) route lookups — no regex compilation.
 * SSR-safe: all DOM access is guarded by `typeof window` checks.
 */

import { batch, signal, computed, untrack } from "sinwan/reactivity";
import type { Signal, Computed } from "sinwan/reactivity";
import type { SinwanComponent } from "sinwan/component";
import type {
  RouteDefinition,
  MatchedRoute,
  NavigateOptions,
  LazyComponent,
  LazyPeek,
  RouteOutcome,
  RouteResult,
  RouterOptions,
  RouterScroll,
} from "./types.ts";
import {
  createRadixTree,
  radixInsert,
  radixSearch,
  normalizePath,
  extractSearchParams,
  type RadixNode,
} from "./matcher.ts";
import { isExternalHref } from "./link-nav.ts";
import {
  mustRun,
  outcomeOf,
  runRoutes,
  settledEntries,
  type Destination,
  type RouteEntry,
} from "./navigation.ts";
import { routeIdentity } from "./outlet.ts";
import { createScrollMemory, type ScrollMemory } from "./scroll-memory.ts";
import { findHashTarget, hashFromHref, nextFrame } from "./scroll.ts";

function hasTrueFlag(value: object, key: string): boolean {
  return key in value && (value as Record<string, unknown>)[key] === true;
}

/** A dynamic `import(…)` in a function's source (kept as is by bundlers and minifiers). */
const DYNAMIC_IMPORT = /\bimport\s*\(/;

/**
 * True for `lazy()` factories (`_SinwanLazy` brand) and for zero-argument
 * functions whose body has a dynamic `import(…)` (`() => import("./Page")`).
 * Any other function is a component: a `cc` component, a function taking
 * props, or a plain zero-argument component. A loader without `import(…)`
 * (`() => fetchModule()`) needs `lazy()`.
 */
export function isLazyComponent(comp: unknown): comp is LazyComponent {
  if (typeof comp !== "function") return false;
  if (hasTrueFlag(comp, "_SinwanComponent")) return false;
  if (hasTrueFlag(comp, "_SinwanLazy")) return true;
  return comp.length === 0 && DYNAMIC_IMPORT.test(Function.prototype.toString.call(comp));
}

/** Mark a dynamic import factory as a lazy route component. */
export function lazy(
  loader: () => Promise<{ default: SinwanComponent }>,
): LazyComponent {
  const factory = (): Promise<{ default: SinwanComponent }> => loader();
  return Object.assign(factory, { _SinwanLazy: true as const });
}

/** Internal leaf data stored in the radix tree. */
interface LeafData {
  route: RouteDefinition;
  fullPattern: string;
  /** Chain of (route, fullPattern) pairs from root to this leaf. */
  chain: { route: RouteDefinition; fullPattern: string }[];
  [key: string]: unknown;
}

/** Redirects one navigation may follow. */
const MAX_REDIRECTS = 10;

/** A navigation on its way. */
interface Step {
  /** `/path?query#hash`. */
  readonly target: string;
  /** What happens to the history once the page is ready. `keep`: the address bar has it already. */
  readonly history: "push" | "replace" | "keep";
  readonly state: unknown;
  /** What happens to the scroll position. */
  readonly scroll: "top" | "restore" | "keep";
  /** Run every loader again. */
  readonly isReload: boolean;
}

interface Pending {
  readonly step: Step;
  readonly abort: AbortController;
  readonly outcome: Promise<RouteOutcome>;
}

function hasWork(route: RouteDefinition): boolean {
  return (
    route.guard !== undefined ||
    route.loader !== undefined ||
    (route.children ?? []).some(hasWork)
  );
}

/** The matches from the top route to the deepest one. */
function chainOf(matched: MatchedRoute | null): readonly MatchedRoute[] {
  const chain: MatchedRoute[] = [];
  for (let match = matched ?? undefined; match; match = match.parent) chain.unshift(match);
  return chain;
}

/** The core router instance. */
export class Router {
  private readonly tree: RadixNode;
  private readonly routeList: RouteDefinition[];
  private readonly _path: Signal<string>;
  private readonly _searchParams: Signal<URLSearchParams>;
  private readonly _matched: Computed<MatchedRoute | null>;
  private readonly _pathView: Computed<string>;
  private readonly _params: Computed<Record<string, string>>;
  private readonly lazyCache = new Map<string, SinwanComponent>();
  private readonly lazyErrors = new Map<string, unknown>();
  private readonly lazyInflight = new Map<string, Promise<SinwanComponent>>();
  private readonly _lazyTick: Signal<number>;
  /** Lazy routes hydrated by suspending: their outlet key ignores the load status. */
  private readonly hydratedLazy = new Set<string>();
  private popstateHandler: (() => void) | null = null;
  private readonly scroll: RouterScroll;
  /** Bumped per navigation so a stale pending hash reveal is dropped. */
  private scrollToken = 0;
  private readonly scrollMemory: ScrollMemory | null;
  /** What the guards and loaders of the page on the screen gave, from the top route down. */
  private readonly _entries: Signal<readonly RouteEntry[]>;
  /** Whether the first page waits for its guards and loaders. */
  private readonly _isWaiting: Signal<boolean>;
  private readonly _isLoading: Signal<boolean>;
  private pending: Pending | null = null;
  /** The address of the page on the screen, when the browser refused to show it. */
  private hiddenAddress: string | null = null;

  /**
   * @param options Router options, or the initial path (1.0 signature).
   */
  constructor(routes: RouteDefinition[], options: string | RouterOptions = {}) {
    const { initialPath, scroll = "preserve" }: RouterOptions =
      typeof options === "string" ? { initialPath: options } : options;
    this.scroll = scroll;
    this.tree = createRadixTree();
    this.routeList = [];
    this._lazyTick = signal(0);

    // Insert all routes (including nested) into the radix tree.
    // Static segments are inserted first so they're checked before
    // param segments during search (insertion order within siblings
    // determines search order, and static children are always checked
    // first in searchNode regardless).
    for (const route of routes) {
      this.insertRoute(route, "");
    }

    const startPath =
      initialPath ??
      (typeof window !== "undefined"
        ? window.location.pathname + window.location.search
        : "/");

    this._path = signal(normalizePath(startPath));
    this._searchParams = signal(extractSearchParams(startPath));

    this._matched = computed(() => this.match(this._path.value));

    this._pathView = computed(() => this._path.value);

    this._params = computed(() => {
      const matched = this._matched.value;
      return matched ? matched.params : {};
    });

    const first = this.destination(startPath);
    const mustWait = mustRun(first, []);
    this._isWaiting = signal(mustWait);
    this._isLoading = signal(false);
    this._entries = signal(mustWait ? [] : settledEntries(first, []));
    this.scrollMemory =
      typeof window !== "undefined" && scroll === "top" && routes.some(hasWork)
        ? createScrollMemory(window)
        : null;

    // Listen to popstate on the client
    if (typeof window !== "undefined") {
      this.popstateHandler = () => {
        this.scrollMemory?.pause();
        void this.begin({
          target: window.location.pathname + window.location.search,
          history: "keep",
          state: undefined,
          scroll: "restore",
          isReload: false,
        });
      };
      window.addEventListener("popstate", this.popstateHandler);

      if (mustWait) void this.load();
      if (this.scroll === "top") {
        const initialHash = hashFromHref(window.location.hash);
        if (initialHash) this.revealHash(initialHash);
      }
    }
  }

  /** The route of a path, with its parents, or `null`. The router stays where it is. */
  match(path: string): MatchedRoute | null {
    const normalized = normalizePath(path);
    const result = radixSearch(this.tree, normalized);
    if (!result) return null;

    // Build the matched route chain (parent → child). The returned match is
    // the deepest (leaf) one, with `parent` pointing up the chain to the root.
    const leaf = result.data as LeafData;
    let matched: MatchedRoute | undefined;
    for (const { route, fullPattern } of leaf.chain) {
      matched = {
        route,
        params: result.params,
        path: normalized,
        matchedPath: fullPattern,
        parent: matched,
      };
    }
    return matched ?? null;
  }

  private destination(target: string): Destination {
    return {
      chain: chainOf(this.match(target)),
      searchParams: extractSearchParams(target),
    };
  }

  /** Recursively insert a route and its children into the tree. */
  private insertRoute(
    route: RouteDefinition,
    parentPath: string,
    parentChain: { route: RouteDefinition; fullPattern: string }[] = [],
  ): void {
    const fullPattern = joinPaths(parentPath, route.path);
    const chain = [...parentChain, { route, fullPattern }];
    const leafData: LeafData = { route, fullPattern, chain };

    radixInsert(this.tree, fullPattern, leafData);
    this.routeList.push(route);

    if (route.children) {
      for (const child of route.children) {
        this.insertRoute(child, fullPattern, chain);
      }
    }
  }

  private bumpLazyTick(): void {
    this._lazyTick.value = this._lazyTick.peek() + 1;
  }

  /** Reactive counter bumped when a lazy load succeeds or fails. */
  get lazyTick(): number {
    return this._lazyTick.value;
  }

  /** Current load snapshot for a lazy cache key (pattern). */
  peekLazy(cacheKey: string): LazyPeek {
    const cached = this.lazyCache.get(cacheKey);
    if (cached) return { status: "ready", component: cached };
    if (this.lazyInflight.has(cacheKey)) return { status: "loading" };
    if (this.lazyErrors.has(cacheKey)) {
      return { status: "error", error: this.lazyErrors.get(cacheKey) };
    }
    return { status: "idle" };
  }

  /**
   * Start a lazy import if needed. Does not retry a stored error: the outlet
   * shows the error UI until the route is navigated to again (or prefetched).
   */
  ensureLazy(cacheKey: string, loader: LazyComponent): void {
    const state = this.peekLazy(cacheKey);
    if (state.status !== "idle") return;
    this.startLazyLoad(cacheKey, loader);
  }

  private startLazyLoad(
    cacheKey: string,
    loader: LazyComponent,
  ): Promise<SinwanComponent> {
    this.lazyErrors.delete(cacheKey);
    // The load leaves `lazyInflight` before the tick, so readers of the tick
    // see "ready" or "error", never a stale "loading".
    const pending = loader().then(
      (mod) => {
        this.lazyInflight.delete(cacheKey);
        this.lazyCache.set(cacheKey, mod.default);
        this.bumpLazyTick();
        return mod.default;
      },
      (err: unknown) => {
        this.lazyInflight.delete(cacheKey);
        this.lazyErrors.set(cacheKey, err);
        this.bumpLazyTick();
        throw err;
      },
    );
    this.lazyInflight.set(cacheKey, pending);
    pending.catch(() => {
      /* prefetch / outlet consume errors via peekLazy */
    });
    return pending;
  }

  /** Current URL path (reactive). */
  get path(): string {
    return this._path.value;
  }

  /** Current path signal (for fine-grained reactivity). */
  get pathSignal(): Signal<string> {
    return this._path;
  }

  /** The current path, read-only (`usePath()`): read `.value`. */
  get pathComputed(): Computed<string> {
    return this._pathView;
  }

  /** Current matched route (reactive). */
  get matched(): MatchedRoute | null {
    return this._matched.value;
  }

  /** Current matched route computed (for fine-grained reactivity). */
  get matchedComputed(): Computed<MatchedRoute | null> {
    return this._matched;
  }

  /** Current route parameters (reactive). */
  get params(): Record<string, string> {
    return this._params.value;
  }

  /** Current search params (reactive). */
  get searchParams(): URLSearchParams {
    return this._searchParams.value;
  }

  /** Whether guards and loaders of a navigation are running (reactive). */
  get isLoading(): boolean {
    return this._isLoading.value;
  }

  /** What the guard and the loader of the matched route at a depth gave (reactive); 0 is the top route. `RouterOutlet` and `useLoaderData` read it. */
  resultAt(depth: number): RouteResult {
    if (this._isWaiting.value) return { status: "loading" };
    return this._entries.value[depth]?.result ?? { status: "ready", data: undefined };
  }

  /** All registered routes. */
  get routes(): RouteDefinition[] {
    return this.routeList;
  }

  /**
   * Navigate to a new path. A relative `to` (`page`, `../x`, `?q=1`, `#top`)
   * is resolved against the current URL, as the browser does for a link.
   * When a route has a guard or something to load, the page on the screen and
   * the address bar stay until the new page is ready.
   */
  navigate(to: string, options: NavigateOptions = {}): void {
    void this.begin({
      target: this.resolveHref(to),
      history: options.replace ? "replace" : "push",
      state: options.state,
      scroll: options.scroll === false ? "keep" : "top",
      isReload: false,
    });
  }

  /**
   * Waits for the guards and loaders of the first page, or for the navigation
   * that runs now. Await it before `renderToString` and before `hydrate`. It
   * never rejects. Without a `window`, a redirect is not followed but given
   * back, so a server can answer with it.
   */
  load(): Promise<RouteOutcome> {
    if (this.pending) return this.pending.outcome;
    return untrack(() => this._isWaiting.value)
      ? this.begin(this.currentStep(false))
      : Promise.resolve(untrack(() => outcomeOf(this._entries.value)));
  }

  /** Runs the guards and loaders of this page again, such as after somebody signed in. The page stays while they run. */
  reload(): Promise<RouteOutcome> {
    return this.begin(this.currentStep(true));
  }

  private currentStep(isReload: boolean): Step {
    return {
      target: this._path.peek() + searchString(this._searchParams.peek()),
      history: "keep",
      state: undefined,
      scroll: "keep",
      isReload,
    };
  }

  /** Starts a navigation, which ends the one before. It is done at once when there is nothing to wait for. */
  private begin(step: Step): Promise<RouteOutcome> {
    const now = this.pending;
    if (now && step.history === "push" && now.step.history === "push" && now.step.target === step.target)
      return now.outcome;
    this.cancel();
    const destination = this.destination(step.target);
    const before = untrack(() => this._entries.value);
    if (!step.isReload && !mustRun(destination, before)) {
      const outcome = this.commit(step, settledEntries(destination, before));
      this.retryFailedLazyRoutes();
      return Promise.resolve(outcome);
    }
    const abort = new AbortController();
    const outcome = this.follow(step, abort.signal);
    this.pending = { step, abort, outcome };
    this._isLoading.value = true;
    return outcome;
  }

  private cancel(): void {
    this.pending?.abort.abort();
    this.pending = null;
  }

  /** Runs guards and loaders, and goes on to where they redirect. A guard can start another navigation, so nothing runs before this one is known. */
  private async follow(first: Step, signal: AbortSignal): Promise<RouteOutcome> {
    await Promise.resolve();
    if (signal.aborted) return { type: "cancelled" };
    const aborted = new Promise<null>((resolve) =>
      signal.addEventListener("abort", () => resolve(null)),
    );
    let step = first;
    for (let redirects = 0; ; redirects += 1) {
      const destination = this.destination(step.target);
      const { chain } = destination;
      const components = chain.flatMap(({ route, matchedPath }) =>
        isLazyComponent(route.component) ? [this.loadLazy(matchedPath, route.component)] : [],
      );
      const before = step.isReload ? [] : untrack(() => this._entries.value);
      const found = await Promise.race([aborted, runRoutes(destination, before, signal)]);
      if (found === null || signal.aborted) return { type: "cancelled" };
      if (!("answer" in found)) {
        await Promise.race([aborted, Promise.allSettled(components)]);
        return signal.aborted ? { type: "cancelled" } : this.commit(step, found);
      }

      if (isExternalHref(found.to)) return this.leave(found.to, step, found.replace);
      const url = new URL(found.to, ROUTER_ORIGIN + step.target);
      const target = url.pathname + url.search + url.hash;
      if (typeof window === "undefined") {
        this.pending = null;
        this._isLoading.value = false;
        return { type: "redirect", to: target };
      }
      if (redirects === MAX_REDIRECTS)
        return this.commit(step, failed(chain, `More than ${MAX_REDIRECTS} redirects, the last one to ${target}`));
      step = {
        ...step,
        target,
        history: found.replace || step.history !== "push" ? "replace" : "push",
        scroll: "top",
      };
    }
  }

  /** Sends the browser to another site. */
  private leave(to: string, step: Step, replace: boolean): RouteOutcome {
    if (!/^(https?:)?\/\//i.test(to))
      return this.commit(step, failed(this.destination(step.target).chain, `Cannot redirect to ${to}`));
    this.pending = null;
    this._isLoading.value = false;
    if (typeof window !== "undefined") {
      if (replace || step.history !== "push") window.location.replace(to);
      else window.location.assign(to);
    }
    return { type: "redirect", to };
  }

  /** Shows a page that is ready. */
  private commit(
    { target, history, state, scroll }: Step,
    entries: readonly RouteEntry[],
  ): RouteOutcome {
    this.pending = null;
    if (typeof window !== "undefined" && history !== "keep") {
      this.hiddenAddress = writeAddress(target, state ?? {}, history) ? null : target;
    }
    batch(() => {
      this._path.value = normalizePath(target);
      this._searchParams.value = extractSearchParams(target);
      this._entries.value = entries;
      this._isWaiting.value = false;
      this._isLoading.value = false;
    });
    this.hydratedLazy.clear();
    if (scroll === "top") this.applyScroll(target);
    if (scroll === "restore") this.restoreScroll();
    else this.scrollMemory?.keep();
    return outcomeOf(entries);
  }

  /** After "back" or "forward": puts the page where it was, once it is drawn. */
  private restoreScroll(): void {
    const token = ++this.scrollToken;
    if (!this.scrollMemory) return;
    void this.whenRouteRendered().then(() => {
      if (token === this.scrollToken) this.scrollMemory?.restore();
    });
  }

  /** `to` as an absolute in-app URL (`/path?query#hash`). */
  private resolveHref(to: string): string {
    if (to.startsWith("/") && !to.startsWith("//")) return to;
    const base =
      this.hiddenAddress !== null
        ? ROUTER_ORIGIN + this.hiddenAddress
        : typeof window !== "undefined"
        ? window.location.href
        : `${ROUTER_ORIGIN}${this._path.peek()}${searchString(this._searchParams.peek())}`;
    const url = new URL(to, base);
    return url.pathname + url.search + url.hash;
  }

  /** Forget the load errors of the routes now matched, so the outlet loads them again. */
  private retryFailedLazyRoutes(): void {
    let retried = false;
    // Untracked: `navigate` may run inside an effect.
    for (let m = untrack(() => this._matched.value) ?? undefined; m; m = m.parent) {
      if (this.lazyErrors.delete(m.matchedPath)) retried = true;
    }
    if (retried) this.bumpLazyTick();
  }

  /**
   * Internal (`RouterOutlet`): a lazy route is being hydrated by suspending
   * on its load. Until the next navigation, its outlet key does not change
   * with the load status, so the hydrated server DOM is kept (not remounted).
   */
  markHydratedLazy(cacheKey: string): void {
    this.hydratedLazy.add(cacheKey);
  }

  /** Internal: whether `markHydratedLazy(cacheKey)` holds (until the next navigation). */
  isHydratedLazy(cacheKey: string): boolean {
    return this.hydratedLazy.has(cacheKey);
  }

  /**
   * The load of a lazy route component (cached, in flight, or started now).
   * The outlet throws it on the server and while hydrating, so rendering waits.
   */
  loadLazy(cacheKey: string, loader: LazyComponent): Promise<SinwanComponent> {
    const cached = this.lazyCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    return this.lazyInflight.get(cacheKey) ?? this.startLazyLoad(cacheKey, loader);
  }

  /** `scroll: "top"`: jump to the top, then to the `#hash` target once rendered. */
  private applyScroll(to: string): void {
    if (this.scroll !== "top" || typeof window === "undefined") return;
    this.scrollToken++;
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    const hash = hashFromHref(to);
    if (hash) this.revealHash(hash);
  }

  private revealHash(hash: string): void {
    const token = ++this.scrollToken;
    void this.whenRouteRendered().then(() => {
      if (token !== this.scrollToken) return;
      findHashTarget(window.document, hash)?.scrollIntoView();
    });
  }

  /** Waits for the page that is loading and the lazy components of the matched chain, then one frame for the DOM. */
  private async whenRouteRendered(): Promise<void> {
    await this.pending?.outcome;
    const loads: Promise<SinwanComponent>[] = [];
    for (let m = this._matched.value ?? undefined; m; m = m.parent) {
      if (isLazyComponent(m.route.component)) {
        loads.push(this.resolveComponent(m.route));
      }
    }
    await Promise.allSettled(loads);
    await nextFrame(window);
  }

  /** Prefetch a route's lazy component into this router's cache. */
  prefetch(path: string): void {
    if (typeof window === "undefined") return;

    const normalized = normalizePath(path);
    const result = radixSearch(this.tree, normalized);
    if (!result) return;

    const leaf = result.data as LeafData;
    const route = leaf.route;
    if (!isLazyComponent(route.component)) return;

    const cacheKey = leaf.fullPattern;
    const state = this.peekLazy(cacheKey);
    if (state.status === "ready" || state.status === "loading") return;
    this.startLazyLoad(cacheKey, route.component);
  }

  /** Resolve a lazy component, using this instance's cache if available. */
  async resolveComponent(
    route: RouteDefinition,
  ): Promise<SinwanComponent> {
    if (!isLazyComponent(route.component)) {
      return route.component;
    }

    return this.loadLazy(this.findFullPattern(route) ?? route.path, route.component);
  }

  /** Find the full pattern for a route. */
  private findFullPattern(route: RouteDefinition): string | undefined {
    return this.searchForRoute(this.tree, route, "");
  }

  private searchForRoute(
    node: RadixNode,
    target: RouteDefinition,
    pathSoFar: string,
  ): string | undefined {
    if (node.route) {
      const leaf = node.route as LeafData;
      if (leaf.route === target) return leaf.fullPattern;
    }
    for (const child of node.children) {
      const seg = child.isParam
        ? "/:" + child.paramName
        : child.isWildcard
          ? "/*"
          : "/" + child.prefix;
      const found = this.searchForRoute(child, target, pathSoFar + seg);
      if (found) return found;
    }
    return undefined;
  }

  /** Clean up event listeners, stop what is loading and drop this instance's lazy cache. */
  dispose(): void {
    this.cancel();
    this._isLoading.value = false;
    this.scrollMemory?.dispose();
    if (this.popstateHandler && typeof window !== "undefined") {
      window.removeEventListener("popstate", this.popstateHandler);
      this.popstateHandler = null;
    }
    this.scrollToken++;
    this.hydratedLazy.clear();
    this.lazyCache.clear();
    this.lazyErrors.clear();
    this.lazyInflight.clear();
  }
}

/** The entries of a page that shows an error in the place of its top route. */
function failed(chain: readonly MatchedRoute[], message: string): readonly RouteEntry[] {
  return chain.slice(0, 1).map((top) => ({
    route: top.route,
    identity: routeIdentity(top),
    query: null,
    result: { status: "error", error: new Error(message) },
  }));
}

/**
 * Puts an address in the address bar. `false` when the browser refuses it:
 * Safari does so in a sandboxed frame, and after 100 navigations in 30 seconds.
 */
function writeAddress(target: string, state: unknown, history: "push" | "replace"): boolean {
  try {
    if (history === "push") window.history.pushState(state, "", target);
    else window.history.replaceState(state, "", target);
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "SecurityError") return false;
    throw error;
  }
}

/** Origin used to resolve relative hrefs without a `window` (any origin works). */
const ROUTER_ORIGIN = "http://sinwan.local";

function searchString(params: URLSearchParams): string {
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** Join parent and child paths. */
function joinPaths(parent: string, child: string): string {
  if (child === "/") return parent || "/";
  // Strip leading slash from child so it's always relative
  const relativeChild = child.startsWith("/") ? child.slice(1) : child;
  if (parent === "/" || parent === "") return "/" + relativeChild;
  return parent + "/" + relativeChild;
}

/**
 * Create a router instance.
 * @param options Router options, or the initial path (1.0 signature).
 */
export function createRouter(
  routes: RouteDefinition[],
  options?: string | RouterOptions,
): Router {
  return new Router(routes, options);
}
