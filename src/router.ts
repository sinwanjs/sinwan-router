/**
 * Sinwan Router — Core Router
 *
 * Manages route state, navigation, and matching using Sinwan's reactivity.
 * Uses a radix tree for O(depth) route lookups — no regex compilation.
 * SSR-safe: all DOM access is guarded by `typeof window` checks.
 */

import { signal, computed, untrack } from "sinwan/reactivity";
import type { Signal, Computed } from "sinwan/reactivity";
import type { SinwanComponent } from "sinwan/component";
import type {
  RouteDefinition,
  MatchedRoute,
  NavigateOptions,
  LazyComponent,
  LazyPeek,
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

    this._matched = computed(() => {
      const path = normalizePath(this._path.value);
      const result = radixSearch(this.tree, path);
      if (!result) return null;

      const leaf = result.data as LeafData;
      const params = result.params;

      // Build the matched route chain (parent → child).
      // The returned matched route is the deepest (leaf) match,
      // with `parent` pointing up the chain to the root.
      let parent: MatchedRoute | undefined;
      let matched: MatchedRoute | undefined;
      for (let i = 0; i < leaf.chain.length; i++) {
        const entry = leaf.chain[i]!;
        const m: MatchedRoute = {
          route: entry.route,
          params,
          path,
          matchedPath: entry.fullPattern,
          parent: i > 0 ? parent : undefined,
        };
        parent = m;
        matched = m; // last one is the deepest
      }
      return matched ?? null;
    });

    this._pathView = computed(() => this._path.value);

    this._params = computed(() => {
      const matched = this._matched.value;
      return matched ? matched.params : {};
    });

    // Listen to popstate on the client
    if (typeof window !== "undefined") {
      this.popstateHandler = () => {
        const url = window.location.pathname + window.location.search;
        this._path.value = normalizePath(url);
        this._searchParams.value = extractSearchParams(url);
        this.hydratedLazy.clear();
        this.retryFailedLazyRoutes();
      };
      window.addEventListener("popstate", this.popstateHandler);

      if (this.scroll === "top") {
        const initialHash = hashFromHref(window.location.hash);
        if (initialHash) this.revealHash(initialHash);
      }
    }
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

  /** All registered routes. */
  get routes(): RouteDefinition[] {
    return this.routeList;
  }

  /**
   * Navigate to a new path. A relative `to` (`page`, `../x`, `?q=1`, `#top`)
   * is resolved against the current URL, as the browser does for a link.
   */
  navigate(to: string, options: NavigateOptions = {}): void {
    const target = this.resolveHref(to);

    if (typeof window !== "undefined") {
      if (options.replace) {
        window.history.replaceState(options.state ?? {}, "", target);
      } else {
        window.history.pushState(options.state ?? {}, "", target);
      }
    }

    this._path.value = normalizePath(target);
    this._searchParams.value = extractSearchParams(target);
    this.hydratedLazy.clear();
    this.retryFailedLazyRoutes();
    if (options.scroll !== false) this.applyScroll(target);
  }

  /** `to` as an absolute in-app URL (`/path?query#hash`). */
  private resolveHref(to: string): string {
    if (to.startsWith("/") && !to.startsWith("//")) return to;
    const base =
      typeof window !== "undefined"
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

  /** Waits for the matched chain's lazy components, then one frame for the DOM. */
  private async whenRouteRendered(): Promise<void> {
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

  /** Clean up event listeners and drop this instance's lazy cache. */
  dispose(): void {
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
