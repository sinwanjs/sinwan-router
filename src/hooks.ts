/**
 * Sinwan Router — Hooks
 *
 * Access the router from components. Call them in a component's body (setup).
 * What they return stays current: `usePath()` and `useRoute()` are computeds
 * (read `.value`), `useParams()` and `useSearchParams()` are live views that
 * read the current URL on every access.
 */

import { inject } from "sinwan/component";
import type { InjectionKey } from "sinwan/component";
import { computed } from "sinwan/reactivity";
import type { Computed } from "sinwan/reactivity";
import { getMatchAtDepth } from "./outlet.ts";
import type { Router } from "./router.ts";
import type { MatchedRoute, NavigateOptions, RouteLoader } from "./types.ts";

/** Injection key for the router instance. */
export const RouterKey: InjectionKey<Router> = Symbol("sinwan.router");

/**
 * Access the router instance. Its getters (`path`, `params`, `matched`,
 * `searchParams`) read signals: in JSX, `{router.path}` updates.
 *
 * @example
 * ```tsx
 * const router = useRouter();
 * router.navigate("/about");
 * ```
 */
export function useRouter(): Router {
  const router = inject(RouterKey);
  if (!router) {
    throw new Error("useRouter() called outside of a Router provider.");
  }
  return router;
}

/**
 * The current route parameters, as a live view: `params.id` reads the
 * current value (tracked in JSX, `computed` and effects). Destructuring
 * (`const { id } = useParams()`) copies the value at that moment.
 *
 * @example
 * ```tsx
 * const params = useParams();
 * return <h1>User {params.id}</h1>;
 * ```
 */
export function useParams(): Record<string, string> {
  const router = useRouter();
  return new Proxy(Object.create(null) as Record<string, string>, {
    get: (_target, key) => (typeof key === "string" ? router.params[key] : undefined),
    has: (_target, key) => typeof key === "string" && key in router.params,
    ownKeys: () => Reflect.ownKeys(router.params),
    getOwnPropertyDescriptor: (_target, key) => {
      if (typeof key !== "string" || !(key in router.params)) return undefined;
      return { value: router.params[key], enumerable: true, configurable: true, writable: false };
    },
  });
}

/**
 * The current query, as a live `URLSearchParams` view: each call
 * (`get`, `has`, `getAll`, iteration, `toString`) reads the current URL.
 *
 * @example
 * ```tsx
 * const searchParams = useSearchParams();
 * return <p>Results for {searchParams.get("q")}</p>;
 * ```
 */
export function useSearchParams(): URLSearchParams {
  const router = useRouter();
  return new Proxy(new URLSearchParams(), {
    get: (_target, key) => {
      const current = router.searchParams;
      const value: unknown = Reflect.get(current, key, current);
      return typeof value === "function" ? value.bind(current) : value;
    },
  });
}

/**
 * The current matched route (deepest match, `parent` links up), as a
 * computed: read `route.value` (tracked).
 *
 * @example
 * ```tsx
 * const route = useRoute();
 * return <h1>{route.value?.route.meta?.title}</h1>;
 * ```
 */
export function useRoute(): Computed<MatchedRoute | null> {
  return useRouter().matchedComputed;
}

/**
 * Get a navigate function (bound to the router).
 *
 * @example
 * ```tsx
 * const navigate = useNavigate();
 * navigate("/users/42");
 * navigate("/login", { replace: true });
 * ```
 */
export function useNavigate(): (to: string, options?: NavigateOptions) => void {
  const router = useRouter();
  return router.navigate.bind(router);
}

/**
 * The current path (no query, no hash), as a computed: read `path.value`.
 *
 * @example
 * ```tsx
 * const path = usePath();
 * return <p>You are on {path.value}</p>;
 * ```
 */
export function usePath(): Computed<string> {
  return useRouter().pathComputed;
}

/** What a loader gave for the matched route that has it, or `null` when no matched route has it. */
function dataOf<T>(router: Router, loader: RouteLoader<T>): { readonly data: T } | null {
  for (let depth = 0, match = getMatchAtDepth(router.matched, depth); match; ) {
    const result = router.resultAt(depth);
    if (match.route.loader === loader && result.status === "ready")
      return { data: result.data as T };
    depth += 1;
    match = getMatchAtDepth(router.matched, depth);
  }
  return null;
}

/**
 * What the loader of a route gave, as a computed: read `.value`. Pass the
 * function that stands at `loader` in the route, which also gives the type.
 * It follows `router.reload()` and navigations that keep the component.
 *
 * @example
 * ```tsx
 * const loadUser = ({ params, signal }: RouteContext) => fetchUser(params.id, signal);
 * // { path: "/users/:id", component: User, loader: loadUser }
 * const user = useLoaderData(loadUser);
 * return <h1>{user.value.name}</h1>;
 * ```
 */
export function useLoaderData<T>(loader: RouteLoader<T>): Computed<T> {
  const router = useRouter();
  const first = dataOf(router, loader);
  if (!first)
    throw new Error("useLoaderData() was given a function that is not the loader of a matched route.");
  let last = first;
  return computed(() => (last = dataOf(router, loader) ?? last).data);
}
