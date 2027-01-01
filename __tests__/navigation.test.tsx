/**
 * Guards, loaders and redirects: what runs, in which order, and what the
 * visitor sees meanwhile.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cc, provide } from "sinwan/component";
import { render } from "sinwan/renderer";
import { effect, flushSync } from "sinwan/reactivity";
import {
  collectRouteDefinitions,
  createRouter,
  lazy,
  NavLink,
  notFound,
  redirect,
  RouterKey,
  RouterOutlet,
  Routes,
  Route,
  useLoaderData,
  type RouteContext,
  type RouteDefinition,
  type Router,
  type RouterOptions,
} from "../src/index.ts";
import { asVNode, installDom, withRouter } from "./helpers.tsx";

/** A promise that the test settles. */
function later<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void } {
  return Promise.withResolvers<T>();
}

/** Lets started guards, loaders and the DOM finish. */
async function settle(): Promise<void> {
  for (let round = 0; round < 20; round += 1) await Promise.resolve();
  flushSync();
}

const Wait = cc(() => <span>wait</span>);
const None = cc(() => <span>none</span>);
const NothingHere = cc(() => <i>nothing here</i>);
const Wrong = cc<{ error?: unknown }>((props) => <b>{String(props.error)}</b>);
const Outer = cc(() => (
  <main>
    <nav>menu</nav>
    <RouterOutlet depth={1} notFound={NothingHere} error={Wrong} />
  </main>
));
const text = (value: string) => cc(() => <p>{value}</p>);
const routers: Router[] = [];

function start(routes: RouteDefinition[], options?: RouterOptions): Router {
  const router = createRouter(routes, options);
  routers.push(router);
  return router;
}

function show(router: Router): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  const App = cc(() => {
    provide(RouterKey, router);
    return <RouterOutlet fallback={Wait} notFound={None} error={Wrong} />;
  });
  render(<App />, root);
  flushSync();
  return root;
}

afterEach(() => {
  for (const router of routers.splice(0)) router.dispose();
});

describe("in the browser", () => {
  let cleanup: () => void = () => {};
  const visit = (url: string): void => {
    cleanup();
    cleanup = installDom(`http://localhost${url}`);
  };
  beforeEach(() => visit("/"));
  afterEach(() => {
    cleanup();
    cleanup = () => {};
  });

  test("routes with nothing to wait for change at once, as before", () => {
    const router = start([{ path: "/", component: text("home") }, { path: "/a", component: text("a") }]);
    router.navigate("/a");
    expect(router.path).toBe("/a");
    expect(router.isLoading).toBe(false);
    expect(window.location.pathname).toBe("/a");
  });

  test("the page and the address stay until the new page is ready", async () => {
    const data = later<string>();
    const load = () => data.promise;
    const Page = cc(() => {
      const found = useLoaderData(load);
      return <p>{found.value}</p>;
    });
    const router = start([{ path: "/", component: text("home") }, { path: "/a", component: Page, loader: load }]);
    const loading: boolean[] = [];
    effect(() => void loading.push(router.isLoading));
    const root = show(router);
    router.navigate("/a?x=1");
    await settle();
    expect([root.textContent, router.path, window.location.pathname]).toEqual(["home", "/", "/"]);
    data.resolve("loaded");
    await settle();
    expect([root.textContent, router.path, window.location.search]).toEqual(["loaded", "/a", "?x=1"]);
    expect(loading).toEqual([false, true, false]);
  });

  test("the first page shows the fallback of the outlet, then the page", async () => {
    visit("/a");
    const data = later<string>();
    const router = start([{ path: "/a", component: text("a"), loader: () => data.promise }]);
    const root = show(router);
    expect(root.textContent).toBe("wait");
    const outcome = router.load();
    data.resolve("");
    expect(await outcome).toEqual({ type: "ready" });
    await settle();
    expect(root.textContent).toBe("a");
    expect(await router.load()).toEqual({ type: "ready" });
  });

  test("guards run from the parent down, then all loaders start together", async () => {
    const log: string[] = [];
    const [outer, inner] = [later<string>(), later<string>()];
    const router = start([
      { path: "/", component: text("home") },
      {
        path: "/s",
        component: Outer,
        guard: async () => void log.push("guard s"),
        loader: () => (log.push("load s"), outer.promise),
        children: [
          {
            path: "/a",
            component: text("a"),
            guard: () => void log.push("guard a"),
            loader: () => (log.push("load a"), inner.promise),
          },
        ],
      },
    ]);
    router.navigate("/s/a");
    await settle();
    expect(log).toEqual(["guard s", "guard a", "load s", "load a"]);
    inner.resolve("");
    outer.resolve("");
    await settle();
    expect(router.path).toBe("/s/a");
  });

  test("a parent keeps its data and its elements while the child changes", async () => {
    const seen: string[] = [];
    const loadTeam = ({ params }: RouteContext) => {
      seen.push(`team ${JSON.stringify(params)}`);
      return `team ${params.team}`;
    };
    const Team = cc(() => {
      const team = useLoaderData(loadTeam);
      return (
        <section>
          <h1>{team.value}</h1>
          <RouterOutlet depth={1} />
        </section>
      );
    });
    const router = start([
      { path: "/", component: text("home") },
      {
        path: "/:team",
        component: Team,
        loader: loadTeam,
        children: [
          { path: "/:id", component: text("member"), loader: ({ params }) => void seen.push(`member ${params.id}`) },
          { path: "/files/*path", component: text("file"), loader: ({ params }) => void seen.push(`file ${params.path}`) },
          { path: "/rest/*", component: text("rest"), loader: ({ params }) => void seen.push(`rest ${params._wildcard}`) },
        ],
      },
    ]);
    const root = show(router);
    router.navigate("/red/1");
    await settle();
    const title = root.querySelector("h1");
    for (const path of ["/red/2", "/red/files/a/b", "/red/rest/c"]) {
      router.navigate(path);
      await settle();
      expect(root.querySelector("h1")).toBe(title);
    }
    router.navigate("/blue/2");
    await settle();
    expect(root.querySelector("h1")?.textContent).toBe("team blue");
    expect(seen).toEqual([
      'team {"team":"red"}',
      "member 1",
      "member 2",
      "file a/b",
      "rest c",
      'team {"team":"blue"}',
      "member 2",
    ]);
  });

  test("a loader runs again for another query only when it has read the query", async () => {
    const seen: string[] = [];
    const router = start([
      { path: "/", component: text("home") },
      {
        path: "/list",
        component: Outer,
        loader: () => void seen.push("plain"),
        children: [{ path: "/a", component: text("a"), loader: ({ searchParams }) => void seen.push(`page ${searchParams.get("page")}`) }],
      },
    ]);
    for (const page of [1, 2, 2]) {
      router.navigate(`/list/a?page=${page}`);
      await settle();
    }
    expect(seen).toEqual(["plain", "page 1", "page 2"]);
  });

  test("a newer click ends the older one, and its loader is told", async () => {
    const slow = later<void>();
    const aborted: string[] = [];
    const router = start([
      { path: "/", component: text("home") },
      {
        path: "/slow",
        component: text("slow"),
        loader: ({ signal, path }) => {
          signal.addEventListener("abort", () => aborted.push(path));
          return slow.promise;
        },
      },
      { path: "/fast", component: text("fast"), loader: () => 1 },
      { path: "/now", component: text("now") },
    ]);
    const root = show(router);
    router.navigate("/slow");
    await settle();
    router.navigate("/fast");
    await settle();
    slow.resolve();
    await settle();
    expect([root.textContent, router.path, aborted]).toEqual(["fast", "/fast", ["/slow"]]);
    router.navigate("/slow");
    router.navigate("/now");
    await settle();
    expect([root.textContent, router.path, router.isLoading]).toEqual(["now", "/now", false]);
  });

  test("a second click on the same link does not load twice", async () => {
    let loads = 0;
    const router = start([{ path: "/", component: text("home") }, { path: "/a", component: text("a"), loader: () => void (loads += 1) }]);
    const before = window.history.length;
    router.navigate("/a");
    router.navigate("/a");
    await settle();
    expect([loads, window.history.length - before]).toEqual([1, 1]);
  });

  test("a guard that starts another navigation loses to it", async () => {
    const router: Router = start([
      { path: "/", component: text("home") },
      { path: "/a", component: text("a"), guard: () => router.navigate("/b") },
      { path: "/b", component: text("b") },
    ]);
    router.navigate("/a");
    await settle();
    expect(router.path).toBe("/b");
  });

  test("a guard that is overtaken does not go on to the next guard", async () => {
    const first = later<void>();
    const log: string[] = [];
    const router = start([
      { path: "/", component: text("home") },
      { path: "/s", component: Outer, guard: () => first.promise, children: [{ path: "/a", component: text("a"), guard: () => void log.push("a") }] },
    ]);
    router.navigate("/s/a");
    await settle();
    router.navigate("/");
    first.resolve();
    await settle();
    expect([router.path, log]).toEqual(["/", []]);
  });

  test("a new page that is overtaken while its component loads is not shown", async () => {
    const code = later<{ default: ReturnType<typeof text> }>();
    const router = start([
      { path: "/", component: text("home") },
      { path: "/a", component: lazy(() => code.promise), loader: () => 1 },
    ]);
    const root = show(router);
    router.navigate("/a");
    await settle();
    expect(root.textContent).toBe("home");
    router.navigate("/");
    code.resolve({ default: text("a") });
    await settle();
    expect(root.textContent).toBe("home");
    router.navigate("/a");
    await settle();
    expect(root.textContent).toBe("a");
  });

  describe("redirects", () => {
    const routes = (guard: RouteDefinition["guard"]): RouteDefinition[] => [
      { path: "/", component: text("home") },
      { path: "/private", component: text("private"), guard },
      { path: "/in", component: text("sign in") },
    ];

    test("the address in between never reaches the history", async () => {
      const router = start(routes(({ path }) => redirect(`/in?back=${path}`)));
      const before = window.history.length;
      router.navigate("/private");
      await settle();
      expect([router.path, router.searchParams.get("back"), window.history.length - before]).toEqual(["/in", "/private", 1]);
    });

    test("one that replaces, and one that is thrown by a loader", async () => {
      const router = start([
        ...routes(() => redirect("in", { replace: true })),
        { path: "/thrown", component: text(""), loader: () => { throw redirect("/in"); } },
      ]);
      const before = window.history.length;
      router.navigate("/private");
      await settle();
      expect([router.path, window.history.length - before]).toEqual(["/in", 0]);
      router.navigate("/thrown");
      await settle();
      expect(router.path).toBe("/in");
    });

    test("on the first page, it takes the place of the address", async () => {
      visit("/private");
      const before = window.history.length;
      const router = start(routes(() => redirect("/in")));
      expect(await router.load()).toEqual({ type: "ready" });
      expect([window.location.pathname, window.history.length - before]).toEqual(["/in", 0]);
    });

    test("a circle ends with an error", async () => {
      const router = start([
        { path: "/", component: text("home") },
        { path: "/a", component: text("a"), guard: () => redirect("/b") },
        { path: "/b", component: text("b"), guard: () => redirect("/a") },
      ]);
      const root = show(router);
      router.navigate("/a");
      expect((await router.load()).type).toBe("error");
      flushSync();
      expect(root.textContent).toContain("More than 10 redirects");
      expect(router.isLoading).toBe(false);
    });

    test("to another site, the browser leaves; other schemes are refused", async () => {
      const left: string[] = [];
      const go = { assign: (to: string) => void left.push(`assign ${to}`), replace: (to: string) => void left.push(`replace ${to}`) };
      Object.defineProperties(window.location, { assign: { value: go.assign }, replace: { value: go.replace } });
      let to = redirect("https://other.example/x");
      const router = start(routes(() => to));
      const root = show(router);
      router.navigate("/private");
      await settle();
      to = redirect("//other.example/y", { replace: true });
      router.navigate("/private");
      await settle();
      expect(left).toEqual(["assign https://other.example/x", "replace //other.example/y"]);
      expect([router.path, router.isLoading]).toEqual(["/", false]);
      to = redirect("javascript:alert(1)");
      router.navigate("/private");
      await settle();
      expect(root.textContent).toContain("Cannot redirect to javascript:");
    });
  });

  describe("no page and errors", () => {
    const routes: RouteDefinition[] = [
      { path: "/", component: text("home") },
      {
        path: "/s",
        component: Outer,
        children: [
          { path: "/a", component: text("a") },
          { path: "/gone", component: text(""), loader: () => notFound() },
          { path: "/closed", component: text(""), guard: () => notFound(), loader: () => { throw new Error("must not load"); } },
          { path: "/bad", component: text(""), loader: () => Promise.reject(new Error("offline")) },
        ],
      },
      { path: "/top", component: text(""), guard: () => { throw notFound(); } },
      { path: "/broken", component: text(""), guard: () => { throw new Error("no"); } },
    ];

    test("show at the depth where they happened, and the parent stays", async () => {
      const router = start(routes);
      const root = show(router);
      router.navigate("/s/a");
      await settle();
      const menu = root.querySelector("nav");
      const seen: (string | null)[] = [];
      for (const path of ["/s/gone", "/s/closed", "/s/bad", "/s/a"]) {
        router.navigate(path);
        await settle();
        expect(root.querySelector("nav")).toBe(menu);
        seen.push(root.textContent);
      }
      expect(seen).toEqual(["menunothing here", "menunothing here", "menuError: offline", "menua"]);
      for (const path of ["/top", "/broken", "/nowhere"]) {
        router.navigate(path);
        await settle();
        seen.push(root.textContent);
      }
      expect(seen.slice(4)).toEqual(["none", "Error: no", "none"]);
    });

    test("the outcome tells which it was", async () => {
      const outcomes = [];
      for (const path of ["/s/gone", "/s/bad", "/nowhere", "/s/a"]) {
        visit(path);
        outcomes.push(await start(routes).load());
      }
      expect(outcomes).toEqual([
        { type: "not-found" },
        { type: "error", error: new Error("offline") },
        { type: "not-found" },
        { type: "ready" },
      ]);
    });

    test("a loader that failed runs again on the next visit", async () => {
      let tries = 0;
      const router = start([
        { path: "/", component: text("home") },
        { path: "/a", component: text("a"), loader: () => { tries += 1; if (tries === 1) throw new Error("offline"); } },
      ]);
      const root = show(router);
      router.navigate("/a");
      await settle();
      expect(root.textContent).toBe("Error: offline");
      router.navigate("/a?again");
      await settle();
      expect(root.textContent).toBe("a");
    });
  });

  test("reload runs guards and loaders again and keeps the elements", async () => {
    let user = "Ada";
    let isIn = true;
    const load = () => user;
    const Page = cc(() => {
      const name = useLoaderData(load);
      return <p>{name.value}</p>;
    });
    const router = start([
      { path: "/", component: text("home") },
      { path: "/me", component: Page, loader: load, guard: () => (isIn ? undefined : redirect("/")) },
    ]);
    const root = show(router);
    router.navigate("/me");
    await settle();
    const element = root.querySelector("p");
    user = "Grace";
    expect(await router.reload()).toEqual({ type: "ready" });
    await settle();
    expect(root.querySelector("p")).toBe(element);
    expect(element?.textContent).toBe("Grace");
    isIn = false;
    await router.reload();
    expect([router.path, window.location.pathname]).toEqual(["/", "/"]);
  });

  test("the first load is cancelled by a click", async () => {
    visit("/slow");
    const router = start([{ path: "/", component: text("home") }, { path: "/slow", component: text(""), loader: () => later().promise }]);
    const root = show(router);
    const first = router.load();
    router.navigate("/");
    expect(await first).toEqual({ type: "cancelled" });
    await settle();
    expect(root.textContent).toBe("home");
  });

  test("dispose stops what is loading", async () => {
    const router = start([{ path: "/", component: text("home") }, { path: "/a", component: text("a"), loader: () => later().promise }]);
    router.navigate("/a");
    const outcome = router.load();
    router.dispose();
    expect([await outcome, router.isLoading, router.path]).toEqual([{ type: "cancelled" }, false, "/"]);
  });

  test("useLoaderData needs the loader of a matched route", () => {
    const router = start([{ path: "/", component: text("home") }]);
    expect(() => withRouter(router, () => useLoaderData(() => 1))).toThrow("not the loader");
  });

  test("useLoaderData keeps its value while its page leaves", async () => {
    const load = () => "data";
    const router = start([{ path: "/", component: text("home") }, { path: "/a", component: text("a"), loader: load }]);
    router.navigate("/a");
    await settle();
    const data = withRouter(router, () => useLoaderData(load));
    router.navigate("/");
    expect(data.value).toBe("data");
  });

  test("Route takes guard and loader", async () => {
    const seen: string[] = [];
    const guard = () => void seen.push("guard");
    const loader = () => void seen.push("loader");
    const root = document.createElement("div");
    const App = cc(() => (
      <Routes>
        <Route path="/" component={text("home")} guard={guard} loader={loader} />
      </Routes>
    ));
    render(<App />, root);
    await settle();
    expect([root.textContent, seen]).toEqual(["home", ["guard", "loader"]]);
    const route = { path: "/b", component: text("b"), guard, loader };
    expect(collectRouteDefinitions([route])).toEqual([route]);
  });
});

describe("on a server", () => {
  const routes: RouteDefinition[] = [
    { path: "/a", component: text("a"), loader: () => "data" },
    { path: "/private/:id", component: text("p"), guard: () => redirect("../in?back=1") },
    { path: "/away", component: text("p"), guard: () => redirect("https://other.example/") },
  ];

  test("nothing runs before load(), and a redirect is given back", async () => {
    const router = start(routes, { initialPath: "/a" });
    expect([router.isLoading, router.resultAt(0)]).toEqual([false, { status: "loading" }]);
    expect(await router.load()).toEqual({ type: "ready" });
    expect(router.resultAt(0)).toEqual({ status: "ready", data: "data" });
    expect(await start(routes, { initialPath: "/private/7" }).load()).toEqual({ type: "redirect", to: "/in?back=1" });
    expect(await start(routes, { initialPath: "/away" }).load()).toEqual({ type: "redirect", to: "https://other.example/" });
  });
});

describe("addresses with other letters", () => {
  const routes: RouteDefinition[] = [
    { path: "/عن", component: text("about") },
    { path: "/a b", component: text("space") },
    { path: "/caf%C3%A9/:id", component: text("cafe") },
    { path: "/bread/:slug", component: text("bread") },
  ];
  test.each([
    ["/عن", "/عن"],
    ["/%D8%B9%D9%86", "/عن"],
    ["/a%20b", "/a b"],
    ["/café/x%2Fy", "/caf%C3%A9/:id"],
    ["/bread/%E0%A4%A", undefined],
  ])("%s", (path, pattern) => {
    expect(createRouter(routes, path).matched?.matchedPath).toBe(pattern);
  });

  test("a NavLink is active however the address is written", () => {
    const router = createRouter(routes, "/%D8%B9%D9%86");
    const link = asVNode(withRouter(router, () => NavLink({ href: "/عن" })));
    expect(link.props.class).toHaveProperty("value", "active");
  });
});
