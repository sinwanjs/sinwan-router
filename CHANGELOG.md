# Changelog

All notable changes to **sinwan-router** are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/) and sinwan-router adheres to [Semantic Versioning](https://semver.org/).

## [2.2.0] — Guards, Loaders and Redirects

### Added

- **`guard` and `loader` on a route.** A guard can answer `redirect(to)` or `notFound()`; a loader gives the data that the component reads with **`useLoaderData(loader)`**. The page on the screen and the address bar stay until the new page is ready, a newer navigation ends the older one, and a parent that stays does not load again. Routes without them behave as before, in the same tick.
- **`router.load()`** waits for the first page, on a server and before `hydrate`; without a `window` it gives a redirect back, so a server can answer 302 or 404. **`router.reload()`** runs guards and loaders again, **`router.isLoading`** is reactive, and **`router.match(path)`** finds a route without going there.
- **`interceptLinks(root, router)`** lets the router follow ordinary `<a>` elements.
- `RouterOutlet` shows `notFound` and `error` at the depth where a guard or loader said so.
- With `scroll: "top"` and a guard or loader, back and forward put the page where it was once it is drawn.

### Fixed

- **An address with other letters or spaces is found after a reload.** The browser gives `/عن` as `/%D8%B9%D9%86`, and fixed parts of a pattern were compared as they are written, so such a route worked by click and was "not found" after a reload. `NavLink` is active for both forms too.
- **The page changes also when the browser refuses the new address.** Safari refuses it in a sandboxed frame, such as a preview, and after 100 navigations in 30 seconds. `navigate` threw, and nothing happened; now only the address bar stays behind, until the next address that the browser takes.

### Changed

- **A broken escape in an address (`/bread/%E0%A4%A`) matches nothing.** The parameter had the raw text before, and a server that decodes the same address answers "not found".

## [2.1.0] — Built Like It Is Tested

sinwan-router 2.1.0 needs **sinwan >= 2.7.0** (built with sinwan-compiler 2.x, whose output disposes computeds with their component).

### Changed

- **Built with sinwan-compiler 2.0.3 and bun-plugin-sinwan 2.0** (was 1.5.1 and 1.3), and with `cache: false`: every file is compiled on its own, so every prop of `Link`, `NavLink`, `RouterOutlet` and `Routes` stays live in apps (the cross-file analysis cannot see the apps that render them). The output was already the same with and without the cache; this keeps it so.
- **The tests now run the compiled code.** Before, the test files went through Bun's plain JSX transform, not the Sinwan compiler; a test preload now compiles them with the build's options (`scripts/sinwan-compiler-options.ts`). Tests that read compiled props now read them through `resolve`, and the default 404 page, layout siblings and live `Link`/`NavLink` attributes are checked in a happy-dom DOM.
- **`check:jsx`** (CI and `prepublishOnly`) compiles `src` in development mode and fails on any compiler diagnostic.
- `Routes` renders its layout siblings through a module-level helper; the route tree and its layout are still read once, at mount.

## [2.0.0] — Live Router State, Server-Rendered Lazy Routes, Agent Docs

sinwan-router 2.0.0 needs **sinwan >= 2.6.1** and, for reactive router reads in JSX, **sinwan-compiler 1.5.1** (bun-plugin-sinwan / vite-plugin-sinwan).

### Breaking

- **`usePath()` returns a `Computed<string>`** and **`useRoute()` a `Computed<MatchedRoute | null>`**: read `.value` (they used to return the value at mount, so a layout kept the first path). `Router.pathComputed` is the new read-only computed behind `usePath()`.
- **Lazy loaders are detected by their dynamic `import(…)`**: a zero-parameter function is a lazy loader only when its source has `import(…)` (`() => import("./Page.tsx")`) or it comes from `lazy()`. Any other function is a component, so a plain zero-parameter component no longer crashes the outlet; a custom loader (`() => fetchModule()`) needs `lazy()`.
- **Peer `sinwan` is `>=2.6.1 <3.0.0`.**
- Internal `link-nav` helpers take the current URL (`/path?query`) instead of the path.

### Added

- **Agent docs** (`agents/`, shipped in the package): one `agents/llms.<name>.txt` per source file (purpose, every export, how it works, runnable examples, pitfalls) and a root `agents/llms.txt` with the rules for routing code. Every `dist/*.d.ts` starts with a pointer to its doc.
- **`check:agents`** script and a `prepublishOnly` script (typecheck, agent docs, tests, build); CI runs the agent docs check.
- `Router.loadLazy(cacheKey, loader)` (the load of a lazy route: cached, in flight, or new); internal `markHydratedLazy`/`isHydratedLazy`.

### Fixed

- **Router state in JSX was read once**: with sinwan-compiler 1.5.1, `{router.path}`, `{router.params.id}`, `{router.searchParams.get("q")}` update on navigation.
- **The hooks returned values from mount time**: `useParams()` and `useSearchParams()` now return live views (same types: `params.id`, `query.get("q")` read the current URL), `usePath()`/`useRoute()` computeds (see Breaking).
- **`Link`/`NavLink` read `href` (and `class`, `target`, `rel`, `download`, `prefetch`, handlers) once**: they are read live.
- **Your `onclick` ran after the navigation**, so `preventDefault()` could not cancel it: it runs first, and the router skips the navigation when it was prevented.
- **`NavLink` was never active for an href with a query or a trailing slash**: active compares the href's path (query, hash, trailing slash ignored).
- **A same-page hash link with another query reloaded the page** (`/a?tab=2#x` on `/a?tab=1`): same page now means same path and query, resolved like a browser link.
- **Relative hrefs were routed as absolute paths** (`navigate("page")` from `/a/b` routed `/page`, the URL said `/a/page`): `navigate` resolves `to` against the current URL.
- **`searchParams` kept the hash** in the last value (`?tab=api#install` → `"api#install"`).
- **A malformed `%` escape in a param threw** while matching: the raw segment is kept.
- **`buildPath` left wildcards unfilled**: `*name` and `*` take the rest of the path.
- **A lazy route failing on its first load showed the loading view forever**: the load leaves the in-flight list before the tick, so the error view shows.
- **A failed lazy route never retried on navigation**: navigating to it again (link, `navigate`, back/forward) loads it again.
- **Lazy routes rendered the loading view on the server**: the outlet throws the load on the server and while hydrating, so renderers wait (the page is in the HTML) and hydration keeps the server DOM (the outlet key of a route hydrated this way stays until the next navigation).
- **README**: peer range and the hooks section match the code.

## [1.1.1] — Carzow palette name

### Changed

- The inline palette behind the default 404, loading and error screens is named after sinwan-ui's renamed default palette, Carzow (formerly Credit Blue). Colors and output are unchanged.

## [1.1.0] — Scroll After Navigation

sinwan-router 1.1.0 adds an opt-in `scroll` option. Existing apps keep the 1.0 behaviour. Peer **sinwan >= 2.0.0 &lt; 3.0.0**.

### Added

- **`scroll: "top"` (`createRouter`, `<Routes scroll>`)**: `navigate()`, and so `Link`, `NavLink` and `useNavigate`, scrolls the window to the top. A `#hash` in the href scrolls to that element once the route has rendered, after lazy routes load. The first page load's hash is revealed the same way. Back and forward keep the browser's own scroll restoration. The default `"preserve"` does not touch scroll.
- **`NavigateOptions.scroll`**: `navigate(to, { scroll: false })` skips scroll handling for one navigation.
- **`RouterOptions` and `RouterScroll`**: Exported types. `createRouter(routes, options)` and `new Router(routes, options)` take `{ initialPath, scroll }`; a string second argument is still the initial path.

## [1.0.3] — Sinwan 2.0, NavLink `class`, and Styled 404

sinwan-router 1.0.3 targets **sinwan 2.0.0**. `Key` comes from `sinwan/control-flow`. Pair with **bun-plugin-sinwan 1.0.0**.

### Breaking

- **Peer `sinwan` is `>=2.0.0 <3.0.0`**: Sinwan 2.0 moved `Key` to `sinwan/control-flow`. The 1.0.2 range `>=1.3.3 <2.0.0` no longer matches.
- **`NavLink` `activeClass` is removed**: Active and idle styles are one `class` value. Pass a string, or `class={({ isActive }) => …}`. When `class` is omitted, an active link gets `"active"`.

### Added

- **Built-in 404 (`RouterOutlet`)**: Omitting `notFound` renders a styled page with the current path and a home link. `fallback` and `error` have matching default shells. A component you pass still wins.
- **`NavLinkClassOptions` and `NavLinkClassFunction`**: Exported from the package entry.

### Changed

- **`Link` and `NavLink` forward Slot props**: Unknown props, including `data-*`, `style`, and `onmouseleave`, reach the `<a>`. `onclick` and `onmouseenter` run after the router’s click and prefetch handlers.
- **Nested layouts stay mounted**: The `RouterOutlet` child of `<Key>` takes one argument, so the parent layout does not remount when only a child param changes.
- **Build externals**: The bundle keeps `sinwan`, `sinwan/component`, `sinwan/control-flow`, `sinwan/reactivity`, `sinwan/renderer`, and the JSX runtimes external. The build fails if the Sinwan runtime is inlined.

## [1.0.2] — NavLink `class` Without `jsxClass`

sinwan-router 1.0.2 passes `NavLink` `class` as a normal reactive attribute. Peer **sinwan >= 1.3.3 &lt; 2.0.0**.

### Fixed

- **`NavLink` class (`components.tsx`)**: Native `class` accepts a reactive value, so the router no longer uses a `jsxClass` escape hatch.

## [1.0.1] — Routes Layout Siblings

### Fixed

- **`<Routes>` layout (`jsx-routes.tsx`)**: Markup next to `<Route>` (a `<nav>`, for example) renders beside `<RouterOutlet>`, not inside the matched page only.

## [1.0.0] — Client Router

### Added

- Radix-tree matching for static segments, `:params`, and `*wildcards`.
- `createRouter`, `navigate`, `prefetch`, and `lazy`.
- `Link`, `NavLink`, `RouterOutlet`, `Routes`, and `Route`.
- Hooks: `useRouter`, `useParams`, `useSearchParams`, `useRoute`, `useNavigate`, `usePath`.
