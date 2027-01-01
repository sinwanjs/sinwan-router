/**
 * Sinwan Router — Public API
 *
 * Client-side router for Sinwan apps, built on Sinwan's reactivity system.
 *
 * @example
 * ```tsx
 * import { createRouter, RouterKey, RouterOutlet, Link } from "sinwan-router";
 * import { cc, provide } from "sinwan/component";
 *
 * const router = createRouter([
 *   { path: "/", component: Home },
 *   { path: "/users/:id", component: UserProfile },
 *   { path: "/about", component: () => import("./About.tsx") },
 * ]);
 *
 * const App = cc(() => {
 *   provide(RouterKey, router);
 *   return (
 *     <div>
 *       <nav>
 *         <Link href="/">Home</Link>
 *         <Link href="/about">About</Link>
 *       </nav>
 *       <RouterOutlet />
 *     </div>
 *   );
 * });
 * ```
 */

// Core router
export { createRouter, Router, isLazyComponent, lazy } from "./router.ts";

// What guards and loaders answer
export { redirect, notFound } from "./answers.ts";

// Path matching utilities (radix tree based)
export {
  createRadixTree,
  radixInsert,
  radixSearch,
  buildPath,
  normalizePath,
  extractSearchParams,
} from "./matcher.ts";
export type { RadixNode, RouteData, MatchResult } from "./matcher.ts";

// Components (direct exports — use useRouter() internally)
export { Link, NavLink, RouterOutlet } from "./components.tsx";
export type {
  LinkProps,
  NavLinkProps,
  NavLinkClassOptions,
  NavLinkClassFunction,
  RouterOutletProps,
} from "./components.tsx";
export {
  Route,
  Routes,
  collectRouteDefinitions,
  isRouteElement,
  layoutNodes,
} from "./jsx-routes.tsx";
export type { RouteProps, RoutesProps } from "./jsx-routes.tsx";

// Ordinary links
export { interceptLinks } from "./link-nav.ts";
export type { InterceptLinksOptions } from "./link-nav.ts";

// Hooks
export {
  useRouter,
  useParams,
  useSearchParams,
  useRoute,
  useNavigate,
  usePath,
  useLoaderData,
  RouterKey,
} from "./hooks.ts";

// Types
export type {
  RouteDefinition,
  RouteComponent,
  LazyComponent,
  MatchedRoute,
  NavigateOptions,
  RouterOptions,
  RouterScroll,
  RouterContextValue,
  LazyPeek,
  RouteContext,
  RouteGuard,
  GuardAnswer,
  RouteLoader,
  RouteRedirect,
  RouteNotFound,
  RouteOutcome,
  RouteResult,
} from "./types.ts";
