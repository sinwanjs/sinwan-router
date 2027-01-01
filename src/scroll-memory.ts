/**
 * Sinwan Router — where each page of the history was scrolled to.
 */

/** A place on a page, in pixels. */
interface Place {
  readonly left: number;
  readonly top: number;
}

/** Remembers the scroll position of each history entry, for pages that are drawn some time after "back" was pressed. */
export interface ScrollMemory {
  /** Stops listening while the address is already the one of the next page. */
  pause(): void;
  /** Keeps where the page is now, and listens again. */
  keep(): void;
  /** Goes to where the page of this history entry was. One that is not known stays where it is. */
  restore(): void;
  dispose(): void;
}

/** The key of the current history entry, or `null` in a browser that cannot tell. */
function entryKey(win: Window): string | null {
  return "navigation" in win ? (win.navigation.currentEntry?.key ?? null) : null;
}

/**
 * Takes over from the browser, which would scroll the old page while the new
 * one is loading. A reload is left to the browser. `null` when the
 * browser cannot tell history entries apart.
 */
export function createScrollMemory(win: Window): ScrollMemory | null {
  if (entryKey(win) === null) return null;
  const places = new Map<string, Place>();
  let paused = false;
  const save = (): void => {
    const key = entryKey(win);
    if (!paused && key !== null) places.set(key, { left: win.scrollX, top: win.scrollY });
  };
  const hand = (to: ScrollRestoration): (() => void) => () => {
    win.history.scrollRestoration = to;
  };
  const [take, give] = [hand("manual"), hand("auto")];
  take();
  save();
  win.addEventListener("scroll", save, { passive: true });
  win.addEventListener("pagehide", give);
  win.addEventListener("pageshow", take);
  return {
    pause() {
      paused = true;
    },
    keep() {
      paused = false;
      save();
    },
    restore() {
      const place = places.get(entryKey(win) ?? "");
      if (place) win.scrollTo({ ...place, behavior: "instant" });
      paused = false;
    },
    dispose() {
      win.removeEventListener("scroll", save);
      win.removeEventListener("pagehide", give);
      win.removeEventListener("pageshow", take);
      give();
    },
  };
}
