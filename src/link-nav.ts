/**
 * Link click interception.
 */

import { normalizePath } from "./matcher.ts";
import type { Router } from "./router.ts";

/** Fields read from a click event to decide client-side navigation. */
export interface LinkClickEvent {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
}

export interface LinkInterceptOptions {
  target?: string;
  download?: string | boolean;
}

/** True when the href should be left to the browser (other origin or scheme). */
export function isExternalHref(href: string): boolean {
  if (href.startsWith("//")) return true;
  const colon = href.indexOf(":");
  if (colon <= 0) return false;
  const slash = href.indexOf("/");
  if (slash !== -1 && slash < colon) return false;
  return true;
}

/** Base for resolving hrefs against the current in-app URL (any origin works). */
const BASE_ORIGIN = "http://sinwan.local";

/**
 * True when the href only changes the hash of the current page: the same path
 * and the same query as `currentUrl` (`/path?query`), and a `#fragment`.
 * Relative hrefs (`#x`, `?q#x`, `page#x`) are resolved against `currentUrl`.
 */
export function isHashOnlyHref(href: string, currentUrl: string): boolean {
  if (!href.includes("#")) return false;
  const current = new URL(currentUrl, BASE_ORIGIN);
  const target = new URL(href, current);
  return (
    target.origin === current.origin &&
    normalizePath(target.pathname) === normalizePath(current.pathname) &&
    target.search === current.search
  );
}

/** Whether this click should be handled by the client router. */
export function shouldInterceptLinkClick(
  event: LinkClickEvent,
  href: string,
  currentUrl: string,
  options: LinkInterceptOptions = {},
): boolean {
  if (event.defaultPrevented) return false;
  if (event.button !== 0) return false;
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) {
    return false;
  }
  if (options.target != null && options.target !== "" && options.target !== "_self") {
    return false;
  }
  if (options.download !== undefined && options.download !== false) {
    return false;
  }
  if (isExternalHref(href)) return false;
  if (isHashOnlyHref(href, currentUrl)) return false;
  return true;
}

/** The router's current in-app URL (`/path?query`), for same-page checks. */
export function currentUrl(router: Pick<Router, "path" | "searchParams">): string {
  const query = router.searchParams.toString();
  return query ? `${router.path}?${query}` : router.path;
}

/** Options of {@link interceptLinks}. */
export interface InterceptLinksOptions {
  /** Whether the router takes this address. Default: when one of its routes matches. */
  accept?: (url: URL) => boolean;
}

/**
 * Lets the router follow ordinary `<a href>` elements inside `root`, such as
 * those of rich text or of HTML that was not made with `Link`. Clicks that
 * `Link` leaves to the browser are left to it here too, and so are addresses
 * that the router does not know.
 *
 * @returns Stops it.
 */
export function interceptLinks(
  root: Node,
  router: Router,
  { accept = (url) => router.match(url.pathname) !== null }: InterceptLinksOptions = {},
): () => void {
  const onClick = (event: Event): void => {
    if (!(event instanceof MouseEvent) || !(event.target instanceof Element)) return;
    const link = event.target.closest("a[href]");
    if (!(link instanceof HTMLAnchorElement)) return;
    const url = new URL(link.href);
    if (url.origin !== window.location.origin || !accept(url)) return;
    const href = url.pathname + url.search + url.hash;
    const isOurs = shouldInterceptLinkClick(event, href, currentUrl(router), {
      target: link.target,
      download: link.hasAttribute("download"),
    });
    if (!isOurs) return;
    event.preventDefault();
    router.navigate(href);
  };
  root.addEventListener("click", onClick);
  return () => root.removeEventListener("click", onClick);
}
