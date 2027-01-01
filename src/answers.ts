/**
 * Sinwan Router — what guards and loaders can answer besides data.
 */

import type { RouteNotFound, RouteRedirect } from "./types.ts";

/** Marks an answer, also one made by another copy of this package. */
const ANSWER = Symbol.for("sinwan.router.answer");

/**
 * Sends the visitor to another address. Return it from a guard or a loader, or
 * throw it from a function that they call.
 *
 * @param options.replace Also take the place of the page the visitor comes from, so "back" skips it.
 */
export function redirect(to: string, options: { replace?: boolean } = {}): RouteRedirect {
  return Object.assign(
    { answer: "redirect" as const, to, replace: options.replace ?? false },
    { [ANSWER]: true },
  );
}

/** Says that there is nothing at this address: the outlet of the route shows its `notFound` view. */
export function notFound(): RouteNotFound {
  return Object.assign({ answer: "not-found" as const }, { [ANSWER]: true });
}

/** Whether a value was made by `redirect()` or `notFound()`. */
export function isAnswer(value: unknown): value is RouteRedirect | RouteNotFound {
  return typeof value === "object" && value !== null && ANSWER in value;
}
