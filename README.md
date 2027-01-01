<div align="left">
  <table border="0" width="100%" align="center">
    <tr>
      <td width="150" align="left">
        <img src="https://avatars.githubusercontent.com/u/252437356?s=400&v=4" alt="Sinwan Logo" width="150" />
      </td>
      <td align="left">
        <h1>Sinwan Router</h1>
        <p>Client-side router for Sinwan apps — declarative matching, params, lazy loading, and prefetching on Sinwan's reactivity system.</p>
        <p>
          <a href="https://github.com/sinwanjs/sinwan-router/stargazers"><img src="https://img.shields.io/github/stars/sinwanjs/sinwan-router.svg?color=ffce3b&label=stars&logo=github" alt="GitHub stars" /></a>
          <a href="https://www.npmjs.com/package/sinwan-router"><img src="https://img.shields.io/npm/dm/sinwan-router?color=42b883&label=downloads&logo=npm" alt="NPM Downloads" /></a>
          <a href="https://www.npmjs.com/package/sinwan-router"><img src="https://img.shields.io/npm/l/sinwan-router?color=35495e&label=license" alt="License" /></a>
        </p>
      </td>
    </tr>
  </table>
</div>

<br clear="both" />

Sinwan Router matches paths with a radix tree (no regex compilation), keeps route state in signals, and remounts only the outlet depth that actually changed.

## Why Sinwan Router?

- **Radix-tree matching** — static segments, `:params`, and `*wildcards` in O(depth). Static routes win over params; params win over catch-alls.
- **Fine-grained reactivity** — `path`, `matched`, `params`, and `searchParams` are signals/computeds. `{router.path}`, `{params.id}` and `{path.value}` in JSX update on navigation (sinwan-compiler 1.5.1+ knows the router).
- **Nested outlets** — parent layouts stay mounted when only a child param changes. Key identity is depth-local, not the full URL.
- **Lazy routes + prefetch** — `() => import("./Page")` or `lazy(...)`. `Link` prefetch and `RouterOutlet` share one per-router cache.
- **Browser-safe links** — `Link` leaves `_blank`, `download`, modifier clicks (`ctrl` / `meta` / `shift` / `alt`), external URLs, and same-page hashes to the browser.

Peer dependency: **sinwan >= 2.7.0 &lt; 3.0.0** (suspension on the server and while hydrating, for lazy routes; built with sinwan-compiler 2.x). Use **sinwan-compiler 2.0.2+** (bun-plugin-sinwan / vite-plugin-sinwan 2.0.1+) so router reads in JSX are reactive.

## Install

```sh
npm install sinwan-router sinwan
```

```sh
bun add sinwan-router sinwan
```

JSX still comes from Sinwan:

```jsonc
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "sinwan",
  },
}
```

## Quick Start

```tsx
import { cc, provide } from "sinwan/component";
import {
  createRouter,
  RouterKey,
  RouterOutlet,
  Link,
  NavLink,
} from "sinwan-router";

const router = createRouter([
  { path: "/", component: Home },
  { path: "/users/:id", component: UserProfile },
  { path: "/about", component: () => import("./About.tsx") },
]);

const App = cc(() => {
  provide(RouterKey, router);
  return (
    <div>
      <nav>
        <Link href="/">Home</Link>
        <NavLink href="/about" class={({ isActive }) => (isActive ? "active" : undefined)}>
          About
        </NavLink>
      </nav>
      <RouterOutlet />
    </div>
  );
});
```

There is no `RouterProvider` component. Provide the instance with `provide(RouterKey, router)` so hooks and outlet components can `inject` it. Or declare routes in JSX with `<Routes>` / `<Route>` — same fields as `RouteDefinition`.

## JSX routes

`<Route>` uses the native route fields: `path`, `component`, `children`, and `meta`. Nested `<Route>` elements become `children` on the parent definition.

```tsx
import { Routes, Route, Link } from "sinwan-router";

const App = cc(() => (
  <Routes>
    <nav>
      <Link href="/">Home</Link>
      <Link href="/users/1">Profile</Link>
    </nav>
    <Route path="/" component={Home} />
    <Route path="/users/:id" component={UserProfile} />
    <Route path="/app" component={AppLayout} meta={{ title: "App" }}>
      <Route path="/" component={AppIndex} />
      <Route path="settings" component={Settings} />
    </Route>
  </Routes>
));
```

`Routes` collects `<Route>` children into a router, provides `RouterKey` to layout siblings (`Link`, `NavLink`), and renders a `<RouterOutlet />`. Put links **inside** `<Routes>` — they need that context. You can still pass `fallback`, `notFound`, `error`, `initialPath`, and `scroll`.

## Routes

```ts
import { createRouter, lazy } from "sinwan-router";

const router = createRouter([
  { path: "/", component: Home },
  { path: "/users/:id", component: UserProfile },
  { path: "/files/*path", component: Files },
  {
    path: "/app",
    component: AppLayout,
    children: [
      { path: "/", component: AppIndex },
      { path: "settings", component: Settings },
    ],
  },
  { path: "/*", component: NotFound },
]);
```

- Addresses are compared without percent-encoding: `/عن` also matches `/%D8%B9%D9%86`. A broken escape (`/%E0%A4%A`) matches nothing.
- `/:id` — named param, URI-decoded, available from `useParams()`.
- `/*` or `/*path` — catch-all. Unnamed wildcards land in `params._wildcard`.
- Nested `children` join onto the parent path. A child `path: "/"` is an index route.
- Route components are not passed params as props. Read them with hooks.

Zero-argument functions with a dynamic import (`() => import("./Page")`) are lazy loaders. Every other function is a component. Wrap any other loader in `lazy()`:

```ts
{ path: "/admin", component: lazy(() => import("./Admin.tsx")) }
```

### Guards and loaders

```tsx
import { redirect, notFound, useLoaderData, type RouteContext } from "sinwan-router";

const mustSignIn = ({ path }: RouteContext) =>
  session.user ? undefined : redirect(`/sign-in?back=${encodeURIComponent(path)}`);

const loadOrder = async ({ params, signal }: RouteContext) => {
  const answer = await fetch(`/api/orders/${params.id}`, { signal });
  return answer.status === 404 ? notFound() : readOrder(await answer.json());
};

const Order = cc(() => {
  const order = useLoaderData(loadOrder);
  return <h1>{order.value.title}</h1>;
});

createRouter([{ path: "/orders/:id", component: Order, guard: mustSignIn, loader: loadOrder }]);
```

- The page on the screen and the address stay until the new page is ready. `router.isLoading` is true meanwhile. A newer navigation ends the older one and aborts its `signal`.
- Guards run on every navigation, from the parent down. Then all loaders start together. A loader does not run again while its own part of the address stays the same, so a parent keeps its data while its child changes. One that reads `searchParams` also runs again for another query.
- `notFound()` and errors show in the outlet of that route; its parents stay.
- `router.reload()` runs both again, for example after signing in or out.
- **A guard is not protection:** it runs in the browser. The server must check every request.
- On a server, `await router.load()` before `renderToString`. It gives `{ type: "redirect", to }` or `{ type: "not-found" }`, so you can answer 302 or 404.

## Navigation

```ts
router.navigate("/users/42");
router.navigate("/login", { replace: true, state: { from: router.path } });
router.prefetch("/about");
router.dispose();
```

`prefetch` and `RouterOutlet` share the same instance cache. `dispose()` removes the listeners and drops that cache.

Links that were not made with `Link`, such as those of rich text, can use the router too:

```ts
const stop = interceptLinks(document, router);
```

### Scroll after navigation

By default the router leaves the window scroll alone (`scroll: "preserve"`). For a site where each page should open at the top, use `scroll: "top"`:

```tsx
const router = createRouter(routes, { scroll: "top" });
// or
<Routes scroll="top">…</Routes>
```

- `navigate()` (and so `Link`, `NavLink`, `useNavigate`) scrolls the window to the top.
- An href with a hash (`/products#pricing`) scrolls to the element with that id once the route has rendered, waiting for lazy routes. Use `scroll-margin-top` on the target to clear a sticky header.
- The hash of the first page load is revealed the same way.
- Back and forward keep the browser's own scroll restoration. When a route has a guard or a loader, the router puts the page back itself once it is drawn (in browsers with the Navigation API).
- `navigate(to, { scroll: false })` skips one navigation, for example a query-param tab switch.

`createRouter(routes, "/path")` still sets the initial path; `createRouter(routes, { initialPath: "/path" })` is the same.

```tsx
<Link href="/users/1" class="nav">
  Profile
</Link>

<Link href="https://sinwanjs.com" target="_blank" rel="noreferrer">
  Docs
</Link>

<NavLink
  href="/users"
  class={({ isActive }) => (isActive ? "nav active" : "nav")}
>
  Users
</NavLink>
```

`NavLink` is active on an exact match or a nested prefix (`/users` matches `/users/42`). Pass `class={({ isActive }) => …}` to choose active vs idle styles (avoids Tailwind utility clashes). With no `class` prop, active links get `"active"` for CSS selectors. Prefetch on hover is on by default; pass `prefetch={false}` to disable.

## Outlet

```tsx
<RouterOutlet />
<RouterOutlet depth={1} fallback={Loading} notFound={NotFound} error={LoadError} />
```

| Prop        | Role                                                                 |
| ----------- | -------------------------------------------------------------------- |
| `depth`     | `0` is the root match; `1` is the first nested child, and so on     |
| `fallback`  | Shown while a lazy import is in flight, and while the first page waits for its guards and loaders |
| `notFound`  | Shown at depth `0` when nothing matches, and at any depth when the guard or loader of the route answers `notFound()`. Omit to use the built-in styled 404 (path + home link). |
| `error`     | Shown when a lazy import, a guard or a loader fails (`{ error?: unknown }` props) |

Put `<RouterOutlet depth={1} />` inside a parent layout to render the child.

## Hooks

All hooks require `provide(RouterKey, router)` on an ancestor.

```tsx
import {
  useRouter,
  useParams,
  useSearchParams,
  useRoute,
  useNavigate,
  usePath,
} from "sinwan-router";

const router = useRouter();           // {router.path}, {router.params.id} stay current in JSX
const params = useParams();           // live view: {params.id} → "42"
const search = useSearchParams();     // live URLSearchParams: {search.get("q")}
const path = usePath();               // Computed<string>: {path.value} → "/users/42"
const route = useRoute();             // Computed<MatchedRoute | null>: {route.value?.route.meta?.title}
const navigate = useNavigate();
navigate("/about", { replace: true });
```

Everything the hooks return stays current, also in a layout that stays mounted. Destructuring (`const { id } = useParams()`) copies the value once.

## Features

- Radix-tree matcher: `createRadixTree`, `radixInsert`, `radixSearch`, `buildPath`, `normalizePath`
- Router: `createRouter` (`initialPath`, `scroll`), `navigate`, `prefetch`, `resolveComponent`, `dispose`, `lazy` / `isLazyComponent`
- Components: `Link`, `NavLink`, `RouterOutlet`, `Routes`, `Route`
- Hooks: `useRouter`, `useParams`, `useSearchParams`, `useRoute`, `useNavigate`, `usePath`, `RouterKey`

## Documentation

- [Documentation v1](https://sinwanjs.com)
- [Sinwan](https://github.com/sinwanjs/sinwan)

## Development

```sh
bun test
bun run typecheck
bun run build
```

## Author

Mohammed Ben Cheikh

## License

MIT
