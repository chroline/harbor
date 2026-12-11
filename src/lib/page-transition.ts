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
  const before = directNavigations;
  const transition = document.startViewTransition(() => {
    // A skipped transition can still invoke its update callback later.
    if (before === directNavigations) flushSync(update);
  });
  running = transition;
  // A superseded transition can reject `ready`; navigation must still complete.
  void transition.ready.catch(() => {});
  void transition.finished.finally(() => {
    if (running === transition) running = undefined;
  });
}
