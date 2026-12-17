import { flushSync } from "react-dom";

let running: ViewTransition | undefined;
let directNavigations = 0;

/** Capture the outgoing page before React replaces it, then cross-blur both snapshots. */
export function transitionPage(update: () => void, { snapshot = true } = {}) {
  running?.skipTransition();
  if (
    !snapshot ||
    !document.startViewTransition ||
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    running = undefined;
    document.documentElement.removeAttribute("data-page-transition");
    directNavigations++;
    update();
    return;
  }

  // Snapshot pseudo-elements live outside the shell and cannot inherit its clip.
  const frame = document.querySelector(".main-content");
  document.documentElement.style.setProperty(
    "--page-frame-radius",
    frame ? getComputedStyle(frame).borderRadius : "0px",
  );
  // Only name the content frame during a transition: a persistent
  // view-transition-name establishes a backdrop root that blocks backdrop-filter.
  document.documentElement.setAttribute("data-page-transition", "");
  const before = directNavigations;
  let transition: ViewTransition;
  try {
    transition = document.startViewTransition(() => {
      // A skipped transition can still invoke its update callback later.
      if (before === directNavigations) flushSync(update);
    });
  } catch (error) {
    document.documentElement.removeAttribute("data-page-transition");
    throw error;
  }
  running = transition;
  // A superseded transition can reject `ready`; navigation must still complete.
  void transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    if (running === transition) {
      running = undefined;
      document.documentElement.removeAttribute("data-page-transition");
    }
  });
}
