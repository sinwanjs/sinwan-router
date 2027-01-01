/**
 * Back and forward to pages that load something, and ordinary links.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cc } from "sinwan/component";
import { flushSync } from "sinwan/reactivity";
import { createRouter, interceptLinks, redirect, type RouteDefinition, type Router } from "../src/index.ts";
import { installDom } from "./helpers.tsx";

const Page = cc(() => <p>page</p>);
let cleanup: () => void = () => {};
let router: Router | undefined;

async function settle(): Promise<void> {
  for (let round = 0; round < 20; round += 1) await Promise.resolve();
  flushSync();
}
/** Lets a drawn page have its frame too. */
async function drawn(): Promise<void> {
  await settle();
  await new Promise((resolve) => window.requestAnimationFrame(resolve));
  await settle();
}

beforeEach(() => {
  cleanup = installDom("http://localhost/");
});
afterEach(() => {
  router?.dispose();
  router = undefined;
  cleanup();
});

describe("back and forward", () => {
  /** A history with keys, and a page that can be scrolled. */
  function fakeHistory(hasKeys = true) {
    const entries = [{ key: "k0", url: "/" }];
    let at = 0;
    const place = { left: 0, top: 0 };
    const scrollTo = (top: number): void => {
      place.top = top;
      window.dispatchEvent(new Event("scroll"));
    };
    const setUrl = (url: string): void => window.history.replaceState({}, "", url);
    const replace = window.history.replaceState.bind(window.history);
    window.history.pushState = (state, title, url) => {
      entries.splice(at + 1, entries.length, { key: `k${entries.length}-${String(url)}`, url: String(url) });
      at += 1;
      replace(state, title, url);
    };
    Object.defineProperties(window, {
      ...(hasKeys ? { navigation: { value: { get currentEntry() { return entries[at]; } } } } : {}),
      scrollX: { get: () => place.left },
      scrollY: { get: () => place.top },
      scrollTo: { value: (to: { top: number }) => scrollTo(to.top) },
    });
    return {
      scrollTo,
      top: () => place.top,
      go(by: number) {
        at += by;
        setUrl(entries[at]?.url ?? "/");
        window.dispatchEvent(new Event("popstate"));
      },
      jump(url: string) {
        entries.splice(at + 1, entries.length, { key: `hash-${url}`, url });
        at += 1;
        setUrl(url);
        window.dispatchEvent(new Event("popstate"));
      },
    };
  }
  const slow = (): { routes: RouteDefinition[]; finish: () => void } => {
    let waiting: (() => void)[] = [];
    return {
      routes: ["/", "/a", "/b"].map((path) => ({
        path,
        component: Page,
        loader: () => new Promise<void>((resolve) => void waiting.push(resolve)),
      })),
      finish() {
        for (const done of waiting.splice(0)) done();
      },
    };
  };

  test("the old page stays where it is while the next one loads, which then opens where it was", async () => {
    const page = fakeHistory();
    const { routes, finish } = slow();
    router = createRouter(routes, { scroll: "top" });
    finish();
    await drawn();
    expect(window.history.scrollRestoration).toBe("manual");
    page.scrollTo(300);
    router.navigate("/a");
    await settle();
    expect(page.top()).toBe(300);
    finish();
    await drawn();
    expect(page.top()).toBe(0);
    page.scrollTo(40);

    page.go(-1);
    await settle();
    page.scrollTo(45);
    expect([router.path, router.isLoading, page.top()]).toEqual(["/a", true, 45]);
    finish();
    await drawn();
    expect([router.path, page.top()]).toEqual(["/", 300]);

    page.go(1);
    finish();
    await settle();
    finish();
    await drawn();
    expect([router.path, page.top()]).toEqual(["/a", 40]);
  });

  test("a jump inside the page is left alone", async () => {
    const page = fakeHistory();
    const { routes, finish } = slow();
    router = createRouter(routes, { scroll: "top" });
    finish();
    await drawn();
    page.scrollTo(500);
    page.jump("/#faq");
    await drawn();
    expect(page.top()).toBe(500);
  });

  test("a click right after back wins, and nothing is scrolled later", async () => {
    const page = fakeHistory();
    const { routes, finish } = slow();
    router = createRouter([...routes, { path: "/now", component: Page }], { scroll: "top" });
    finish();
    await drawn();
    page.scrollTo(300);
    router.navigate("/now");
    await drawn();
    page.go(-1);
    router.navigate("/now");
    await drawn();
    expect([router.path, page.top()]).toEqual(["/now", 0]);
  });

  test("the browser takes over again on a reload and when the router stops", () => {
    fakeHistory();
    router = createRouter(slow().routes, { scroll: "top" });
    window.dispatchEvent(new Event("pagehide"));
    expect(window.history.scrollRestoration).toBe("auto");
    window.dispatchEvent(new Event("pageshow"));
    expect(window.history.scrollRestoration).toBe("manual");
    router.dispose();
    expect(window.history.scrollRestoration).toBe("auto");
  });

  test.each([
    ["without keys of the history", false, "top" as const, true],
    ["when scroll is preserved", true, "preserve" as const, true],
    ["when nothing has to load", true, "top" as const, false],
  ])("the browser scrolls by itself %s", (_name, hasKeys, scroll, hasLoaders) => {
    fakeHistory(hasKeys);
    router = createRouter(hasLoaders ? slow().routes : [{ path: "/", component: Page }], { scroll });
    expect(window.history.scrollRestoration).toBe("auto");
  });

  test("a guard that redirects after back takes the place of that entry", async () => {
    let isIn = true;
    router = createRouter([
      { path: "/", component: Page, guard: ({ searchParams }) => (isIn || searchParams.has("free") ? undefined : redirect("/in")) },
      { path: "/in", component: Page },
    ]);
    await settle();
    router.navigate("/in");
    isIn = false;
    window.history.replaceState({}, "", "/");
    window.dispatchEvent(new Event("popstate"));
    await settle();
    expect([router.path, window.location.pathname]).toEqual(["/in", "/in"]);
  });
});

describe("a browser that refuses a new address", () => {
  test("still changes the page, and the next address that it takes is right again", () => {
    router = createRouter([
      { path: "/", component: Page },
      { path: "/shop/bread", component: Page },
      { path: "/shop/cake", component: Page },
    ]);
    const { history } = window;
    const push = history.pushState.bind(history);
    const refuse = (): never => {
      throw new DOMException("Blocked attempt to use history.pushState()", "SecurityError");
    };
    history.pushState = refuse;
    router.navigate("/shop/bread?size=2");
    expect([router.path, router.searchParams.get("size"), window.location.pathname]).toEqual(["/shop/bread", "2", "/"]);
    history.pushState = push;
    router.navigate("cake");
    expect([router.path, window.location.pathname]).toEqual(["/shop/cake", "/shop/cake"]);
    router.navigate("bread");
    expect(window.location.pathname).toBe("/shop/bread");
  });

  test("another mistake is not hidden", () => {
    router = createRouter([{ path: "/", component: Page }]);
    window.history.pushState = () => {
      throw new DOMException("The state could not be cloned", "DataCloneError");
    };
    expect(() => router?.navigate("/?page=2")).toThrow("could not be cloned");
  });
});

describe("interceptLinks", () => {
  function click(html: string, options: MouseEventInit = {}): boolean {
    document.body.innerHTML = html;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...options });
    (document.body.querySelector("[data-hit]") ?? document.body).dispatchEvent(event);
    return event.defaultPrevented;
  }
  const routes: RouteDefinition[] = [
    { path: "/", component: Page },
    { path: "/about", component: Page },
  ];

  test("the router follows links to its own pages, and the browser the others", () => {
    router = createRouter(routes);
    const stop = interceptLinks(document, router);
    expect(click(`<a href="/about?x=1#top"><b data-hit>about</b></a>`)).toBe(true);
    expect([router.path, window.location.hash]).toEqual(["/about", "#top"]);
    for (const html of [
      `<a data-hit href="/files/a.pdf">file</a>`,
      `<a data-hit href="https://other.example/about">other</a>`,
      `<a data-hit href="mailto:a@b.example">mail</a>`,
      `<a data-hit href="/" target="_blank">tab</a>`,
      `<a data-hit href="/" download>save</a>`,
      `<a data-hit>no address</a>`,
      `<p data-hit>text</p>`,
    ])
      expect(click(html)).toBe(false);
    expect(click(`<a data-hit href="/">home</a>`, { ctrlKey: true })).toBe(false);
    document.dispatchEvent(new Event("click"));
    expect(router.path).toBe("/about");
    stop();
    expect(click(`<a data-hit href="/">home</a>`)).toBe(false);
  });

  test("accept decides which addresses are for the router", () => {
    router = createRouter([...routes, { path: "/*", component: Page }]);
    const stop = interceptLinks(document, router, { accept: (url) => !url.pathname.startsWith("/files") });
    expect(click(`<a data-hit href="/files/a">file</a>`)).toBe(false);
    expect(click(`<a data-hit href="/none">none</a>`)).toBe(true);
    stop();
  });
});
