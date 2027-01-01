/**
 * Sinwan Router — Type Definitions
 */

import type { SinwanComponent } from "sinwan/component";

// ─── Route Definitions ─────────────────────────────────────

/** A component that can be rendered by a route. */
export type RouteComponent =
  | SinwanComponent
  | LazyComponent;

/** A lazy-loaded component factory. */
export type LazyComponent = (() => Promise<{
  default: SinwanComponent;
}>) & {
  _SinwanLazy?: true;
};

/** A single route definition. */
export interface RouteDefinition {
  /** URL path pattern, e.g. `/`, `/users/:id`, `/posts/:slug/comments` */
  path: string;
  /** Component to render when the route matches. */
  component: RouteComponent;
  /** Optional child routes for nested routing. */
  children?: RouteDefinition[];
  /** Optional metadata for the route (e.g. title, breadcrumb). */
  meta?: Record<string, unknown>;
  /** Runs before each navigation to this route or below it, from the parent down. It can answer with `redirect()` or `notFound()`. */
  guard?: RouteGuard;
  /** Loads what the component reads with `useLoaderData(loader)`. The page before it stays until every loader of the new one is done. */
  loader?: RouteLoader<unknown>;
}

// ─── Guards and Loaders ────────────────────────────────────

/** What a guard and a loader know about the navigation. */
export interface RouteContext {
  /** The whole path of the navigation. */
  readonly path: string;
  /** The parameters in the pattern of this route and of its parents, not those of its children. */
  readonly params: Readonly<Record<string, string>>;
  /** The query of the navigation. A loader that reads it runs again when the query changes. */
  readonly searchParams: URLSearchParams;
  /** Aborted when another navigation starts. */
  readonly signal: AbortSignal;
}

/** Answer of a guard or loader: go to another address. Made by `redirect()`. */
export interface RouteRedirect {
  readonly answer: "redirect";
  readonly to: string;
  readonly replace: boolean;
}

/** Answer of a guard or loader: there is nothing at this address. Made by `notFound()`. */
export interface RouteNotFound {
  readonly answer: "not-found";
}

/** What a guard answers. Nothing means that the navigation goes on. */
export type GuardAnswer = void | RouteRedirect | RouteNotFound;

/** Decides whether a route may be opened. It runs in the browser, so it guides people and protects nothing. */
export type RouteGuard = (context: RouteContext) => GuardAnswer | Promise<GuardAnswer>;

/** Loads the data of a route. */
export type RouteLoader<T> = (
  context: RouteContext,
) => T | RouteRedirect | RouteNotFound | Promise<T | RouteRedirect | RouteNotFound>;

/** How a navigation ended. */
export type RouteOutcome =
  | { readonly type: "ready" }
  | { readonly type: "not-found" }
  | { readonly type: "error"; readonly error: unknown }
  /** Only without a `window`, or when the address is on another site: the caller sends the visitor there. */
  | { readonly type: "redirect"; readonly to: string }
  /** Another navigation took its place. */
  | { readonly type: "cancelled" };

/** What the loader of one matched route gave. */
export type RouteResult =
  | { readonly status: "ready"; readonly data: unknown }
  | { readonly status: "loading" }
  | { readonly status: "not-found" }
  | { readonly status: "error"; readonly error: unknown };

/** A matched route with extracted parameters. */
export interface MatchedRoute {
  /** The original route definition. */
  route: RouteDefinition;
  /** Extracted path parameters (e.g. `{ id: "42" }` for `/users/:id`). */
  params: Record<string, string>;
  /** The full URL path that was matched. */
  path: string;
  /** The portion of the URL consumed by this route (for nested routes). */
  matchedPath: string;
  /** Parent match in the route chain (for nested routing). */
  parent?: MatchedRoute;
}

// ─── Navigation ────────────────────────────────────────────

/** Options for navigation. */
export interface NavigateOptions {
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean;
  /** Optional state object to associate with the history entry. */
  state?: unknown;
  /**
   * Set to `false` to skip the router's `scroll` handling for this one
   * navigation (for example, a query-param tab switch).
   */
  scroll?: boolean;
}

/**
 * Window scroll after client navigation.
 * - `"preserve"`: leave the scroll position alone (default).
 * - `"top"`: scroll to the top, or to the element named by the URL `#hash`
 *   once the route has rendered (lazy routes included).
 */
export type RouterScroll = "preserve" | "top";

/** Options for `createRouter` / `new Router`. */
export interface RouterOptions {
  /** Starting path. Defaults to `window.location` on the client, `/` on the server. */
  initialPath?: string;
  /**
   * Window scroll after `navigate()` (Link, NavLink, `useNavigate`).
   * With `"top"`, the hash of the first page load is revealed too.
   * Back/forward keep the browser's own scroll restoration, unless a route has
   * a guard or a loader: the router then puts the page back where it was, once
   * it is drawn (in browsers with the Navigation API).
   * @default "preserve"
   */
  scroll?: RouterScroll;
}

// ─── Router Context ────────────────────────────────────────

/** The router context value provided to descendant components. */
export interface RouterContextValue {
  /** Current URL path (reactive). */
  readonly path: string;
  /** Current matched route (reactive). */
  readonly matched: MatchedRoute | null;
  /** Current route parameters (reactive). */
  readonly params: Record<string, string>;
  /** Current search params (reactive). */
  readonly searchParams: URLSearchParams;
  /** Navigate to a new path. */
  navigate: (to: string, options?: NavigateOptions) => void;
  /** Prefetch a route's lazy component. */
  prefetch: (path: string) => void;
  /** All registered routes. */
  readonly routes: RouteDefinition[];
  /** Whether guards and loaders of a navigation are running (reactive). */
  readonly isLoading: boolean;
}

/** Snapshot of a lazy route's load state. */
export type LazyPeek =
  | { status: "ready"; component: SinwanComponent }
  | { status: "error"; error: unknown }
  | { status: "loading" }
  | { status: "idle" };
