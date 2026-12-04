/**
 * Link click interception.
 */

import { normalizePath } from "./matcher.ts";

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
