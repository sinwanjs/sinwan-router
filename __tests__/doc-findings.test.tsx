/**
 * Issues found while writing the agent docs (sinwan-router 2.0.0), one block
 * each. See sinwan-agent/sinwan-router/router-doc-findings.md. (1 is the
 * compiler side: sinwan-compiler `__tests__/router-sources.test.ts`.)
 */

import { describe, expect, test } from "bun:test";
import { cc } from "sinwan/component";
import { computed, effect } from "sinwan/reactivity";
import { setHydrationMode } from "sinwan/renderer/web";
import { Link, NavLink, RouterOutlet } from "../src/components.tsx";
import { useParams, usePath, useRoute, useSearchParams } from "../src/hooks.ts";
import { isHashOnlyHref } from "../src/link-nav.ts";
import { buildPath, createRadixTree, extractSearchParams, radixInsert, radixSearch } from "../src/matcher.ts";
import { createRouter, isLazyComponent, lazy, Router } from "../src/router.ts";
import type { LinkClickEvent } from "../src/link-nav.ts";
import { About, Failed, Home, Loading, asKey, asVNode, fakeClick, setupWindow, teardownWindow, waitForLazyStatus, withRouter } from "./helpers.tsx";

const routes = [
  { path: "/", component: Home },
  { path: "/about", component: About },
  { path: "/users/:id", component: Home },
];

function handler(node: { props: Record<string, unknown> }, name: string): (event: LinkClickEvent) => void {
  const fn = node.props[name];
  if (typeof fn !== "function") throw new Error(`expected ${name}`);
  return fn as (event: LinkClickEvent) => void;
}

describe("1. router getters are signal reads", () => {
  test("a computed over router.path, params and searchParams follows navigation", () => {
    const router = createRouter(routes, "/users/1?q=a");
    const view = computed(() => `${router.path} ${router.params.id} ${router.searchParams.get("q")}`);
    expect(view.value).toBe("/users/1 1 a");
    router.navigate("/users/2?q=b");
    expect(view.value).toBe("/users/2 2 b");
  });
});

describe("2. hooks stay current", () => {
  test("usePath and useRoute are computeds; useParams and useSearchParams are live views", () => {
    const router = createRouter(routes, "/users/1?q=a");
    const { path, route, params, query } = withRouter(router, () => ({
      path: usePath(),
      route: useRoute(),
      params: useParams(),
      query: useSearchParams(),
    }));
    const seen: string[] = [];
    effect(() => {
      seen.push(`${path.value} ${route.value?.route.path} ${params.id} ${query.get("q")}`);
    });
    router.navigate("/users/2?q=b");
    expect(`${path.value} ${params.id} ${query.get("q")}`).toBe("/users/2 2 b");
    expect({ ...params }).toEqual({ id: "2" });
    expect("id" in params).toBe(true);
    expect(Object.keys(params)).toEqual(["id"]);
    router.navigate("/about");
    expect(params.id).toBeUndefined();
    expect("id" in params).toBe(false);
    expect(Object.getOwnPropertyDescriptor(params, "id")).toBeUndefined();
    expect((params as Record<symbol, unknown>)[Symbol.iterator]).toBeUndefined();
    expect(Reflect.has(params, Symbol.iterator)).toBe(false);
    expect(seen[0]).toBe("/users/1 /users/:id 1 a");
  });
});

describe("3–4. Link and NavLink read props live; the user's onclick runs first", () => {
  test("handlers read the current href", () => {
    const router = createRouter(routes, "/");
    const props = { href: "/about", children: "x" };
    const link = asVNode(withRouter(router, () => Link(props)));
    props.href = "/users/7";
    handler(link, "onclick")(fakeClick());
    expect(router.path).toBe("/users/7");
  });

  test("a user onclick that calls preventDefault cancels the navigation", () => {
    const router = createRouter(routes, "/");
    let calls = 0;
    const link = asVNode(
      withRouter(router, () =>
        Link({
          href: "/about",
          onclick: (event: MouseEvent) => {
            calls++;
            event.preventDefault();
          },
        }),
      ),
    );
    const event = fakeClick();
    // Make defaultPrevented follow preventDefault, like a real event.
    const live = Object.defineProperty(event, "defaultPrevented", { get: () => prevented, configurable: true });
    let prevented = false;
    live.preventDefault = () => {
      prevented = true;
    };
    handler(link, "onclick")(live);
    expect(calls).toBe(1);
    expect(router.path).toBe("/");
  });

  test("mouseenter prefetches the current href unless prefetch is false", () => {
    setupWindow();
    try {
      let loads = 0;
      const Lazy = lazy(async () => {
        loads++;
        return { default: About };
      });
      const router = createRouter([{ path: "/lazy", component: Lazy }], "/");
      const props: { href: string; prefetch?: boolean } = { href: "/nope" };
      const link = asVNode(withRouter(router, () => NavLink(props)));
      props.href = "/lazy";
      handler(link, "onmouseenter")(fakeClick());
      props.prefetch = false;
      handler(link, "onmouseenter")(fakeClick());
      expect(loads).toBe(1);
    } finally {
      teardownWindow();
    }
  });
});

describe("5. NavLink compares normalized paths", () => {
  test.each([
    ["/users?tab=1", "/users", "active"],
    ["/users/", "/users", "active"],
    ["/users#top", "/users/7", "active"],
    ["/", "/users", ""],
    ["https://example.com/users", "/users", ""],
  ])("href %s on %s", (href, path, expected) => {
    const router = createRouter([...routes, { path: "/users", component: Home }], path);
    const link = asVNode(withRouter(router, () => NavLink({ href })));
    const cls = link.props.class as { value: string };
    expect(cls.value).toBe(expected);
  });
});

describe("6. same-page hashes need the same query", () => {
  test("a query change is a navigation, not a hash jump", () => {
    expect(isHashOnlyHref("/a?tab=2#x", "/a?tab=1")).toBe(false);
    expect(isHashOnlyHref("/a?tab=1#x", "/a?tab=1")).toBe(true);
  });
});

describe("7. relative hrefs resolve like the browser", () => {
  test("against the window location", () => {
    setupWindow("/a/b?x=1");
    const location = (globalThis as unknown as { window: { location: Record<string, string> } }).window.location;
    Object.defineProperty(location, "href", { get: () => `http://localhost${location.pathname}${location.search}` });
    try {
      const router = new Router([{ path: "/a/page", component: Home }, { path: "/a/b", component: Home }], "/a/b?x=1");
      router.navigate("page?y=2#top");
      expect(router.path).toBe("/a/page");
      expect(router.searchParams.get("y")).toBe("2");
      expect(location.pathname).toBe("/a/page");
    } finally {
      teardownWindow();
    }
  });

  test("against the router's URL without a window (server)", () => {
    const router = createRouter([{ path: "/docs/intro", component: Home }], "/docs/start?v=1");
    router.navigate("intro");
    expect(router.path).toBe("/docs/intro");
    router.navigate("?v=2");
    expect(`${router.path} ${router.searchParams.get("v")}`).toBe("/docs/intro 2");
    router.navigate("//evil.example/x");
    expect(router.path).toBe("/x");
  });
});

describe("8–10. matcher", () => {
  test("the hash is not part of the query", () => {
    expect(extractSearchParams("/a?x=1#h").get("x")).toBe("1");
    expect(extractSearchParams("/a#h?x=1").get("x")).toBeNull();
  });

  test("a malformed escape is kept raw instead of throwing", () => {
    const tree = createRadixTree();
    radixInsert(tree, "/u/:id", {});
    expect(radixSearch(tree, "/u/%E0%A4%A")?.params.id).toBe("%E0%A4%A");
  });

  test("buildPath fills wildcards", () => {
    expect(buildPath("/files/*path", { path: "a b/c.txt" })).toBe("/files/a%20b/c.txt");
    expect(buildPath("/x/*", { _wildcard: "y/z" })).toBe("/x/y/z");
    expect(buildPath("/x/*", {})).toBe("/x/");
    expect(() => buildPath("/files/*path", {})).toThrow('Missing param "path"');
  });
});

describe("11–12. failed lazy routes", () => {
  test("the error is visible as soon as the load fails", async () => {
    const router = createRouter([{ path: "/bad", component: lazy(() => Promise.reject(new Error("net"))) }], "/bad");
    const keys: string[] = [];
    effect(() => {
      void router.lazyTick;
      keys.push(router.peekLazy("/bad").status);
    });
    router.ensureLazy("/bad", router.routes[0]!.component as Parameters<Router["ensureLazy"]>[1]);
    await waitForLazyStatus(router, "/bad", "error");
    expect(keys.at(-1)).toBe("error");
  });

  test("navigating to a failed route again retries it", async () => {
    let fail = true;
    const Flaky = lazy(() => (fail ? Promise.reject(new Error("net")) : Promise.resolve({ default: About })));
    const router = createRouter([{ path: "/", component: Home }, { path: "/flaky", component: Flaky }], "/flaky");
    router.ensureLazy("/flaky", Flaky);
    await waitForLazyStatus(router, "/flaky", "error");
    fail = false;
    router.navigate("/");
    router.navigate("/flaky");
    expect(router.peekLazy("/flaky").status).toBe("idle");
    router.ensureLazy("/flaky", Flaky);
    await waitForLazyStatus(router, "/flaky", "ready");
  });

  test("back/forward to a failed route retries it too", async () => {
    const handlers: (() => void)[] = [];
    setupWindow("/bad");
    const win = (globalThis as unknown as { window: { addEventListener: (e: string, h: () => void) => void } }).window;
    win.addEventListener = (_event, h) => {
      handlers.push(h);
    };
    try {
      const Bad = lazy(() => Promise.reject(new Error("net")));
      const router = new Router([{ path: "/bad", component: Bad }]);
      router.ensureLazy("/bad", Bad);
      await waitForLazyStatus(router, "/bad", "error");
      handlers[0]!();
      expect(router.peekLazy("/bad").status).toBe("idle");
    } finally {
      teardownWindow();
    }
  });
});

describe("13. zero-parameter components are components", () => {
  test("only lazy() and import() loaders are lazy", () => {
    function Plain() {
      return null;
    }
    const importLoader = () => import("./helpers.tsx").then((m) => ({ default: m.About }));
    const customLoader = () => Promise.resolve({ default: About });
    expect(isLazyComponent(Plain)).toBe(false);
    expect(isLazyComponent(importLoader)).toBe(true);
    expect(isLazyComponent(customLoader)).toBe(false);
    expect(isLazyComponent(lazy(customLoader))).toBe(true);
  });

  test("the outlet renders a plain zero-parameter component", () => {
    const Plain = () => null;
    const router = createRouter([{ path: "/", component: Plain }], "/");
    const node = withRouter(router, () => asKey(RouterOutlet({})).props.children());
    expect(node?.tag).toBe(Plain);
  });
});

describe("14. lazy routes wait on the server and while hydrating", () => {
  function suspended(router: Router, run = () => asKey(RouterOutlet({ fallback: Loading, error: Failed })).props.children()) {
    const node = asVNode(withRouter(router, run));
    const Suspended = node.tag as (props: Record<string, unknown>) => unknown;
    return () => withRouter(router, () => Suspended(node.props));
  }

  test("without a window the outlet renders a component that throws the load, then the page", async () => {
    const router = createRouter([{ path: "/lazy", component: lazy(async () => ({ default: About })) }], "/lazy");
    const render = suspended(router);
    let thrown: unknown;
    try {
      render();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Promise);
    await thrown;
    expect(asVNode(render()).tag).toBe(About);
  });

  test("a failed load renders the error view", async () => {
    const router = createRouter([{ path: "/bad", component: lazy(() => Promise.reject(new Error("net"))) }], "/bad");
    const render = suspended(router);
    await (async () => {
      try {
        render();
      } catch (error) {
        await Promise.resolve(error).catch(() => {});
      }
    })();
    await waitForLazyStatus(router, "/bad", "error");
    expect(asVNode(render()).tag).toBe(Failed);
  });

  test("in the browser it suspends only while hydrating", () => {
    setupWindow("/lazy");
    try {
      const router = new Router([{ path: "/lazy", component: lazy(async () => ({ default: About })) }]);
      // Like <Key>: the key is computed first, then the content.
      const outlet = () =>
        withRouter(router, () => {
          const key = asKey(RouterOutlet({ fallback: Loading }));
          return { when: key.props.when(), node: key.props.children() };
        });
      expect(asVNode(outlet().node).tag).toBe(Loading);
      setHydrationMode(true);
      const hydrating = outlet();
      setHydrationMode(false);
      expect(hydrating.when).toBe("/lazy:hydrated");
      expect(asVNode(hydrating.node).tag).not.toBe(Loading);
      // Until the next navigation the key stays, whatever the load does.
      expect(outlet().when).toBe("/lazy:hydrated");
      router.navigate("/lazy");
      expect(outlet().when).not.toBe("/lazy:hydrated");
    } finally {
      setHydrationMode(false);
      teardownWindow();
    }
  });

  test("Router.loadLazy reuses the cache and the load in flight", async () => {
    let loads = 0;
    const loader = lazy(async () => {
      loads++;
      return { default: cc(() => null) };
    });
    const router = createRouter([{ path: "/x", component: loader }], "/");
    const [a, b] = await Promise.all([router.loadLazy("/x", loader), router.loadLazy("/x", loader)]);
    expect(a).toBe(b);
    expect(await router.loadLazy("/x", loader)).toBe(a);
    expect(loads).toBe(1);
  });
});
