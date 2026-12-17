// Run with Vite running: ego-browser nodejs < tests/page-transitions-browser.mjs
// Set globalThis.HARBOR_QA_SPACE to reuse a QA task space.
const assert = (await import("node:assert/strict")).default;
const task = globalThis.HARBOR_QA_SPACE
  ? await useTaskSpace(globalThis.HARBOR_QA_SPACE)
  : await createTaskSpace("Harbor page transition QA");
console.log({ spaceId: task.spaceId });
const page = task.page("p1");
await page.cdp("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
});
await page.goto(globalThis.HARBOR_QA_URL ?? "http://127.0.0.1:1420/tests/ui.html");
await page.waitForSelector('[role="textbox"][aria-label="Describe a new task"]');
if (!(await page.evaluate(() => document.querySelector("#harbor-sidebar")?.getBoundingClientRect().width > 0)))
  await page.click('button[aria-label="Toggle Sidebar"]');
await page.evaluate(() => {
  window.__pageTransitions = [];
  window.__transitionStarts = 0;
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = (update) => {
    window.__transitionStarts++;
    const transition = start(update);
    transition.ready.then(() => {
      const animations = document.getAnimations().filter((animation) =>
        ["page-blur-in", "page-blur-out"].includes(animation.animationName),
      );
      for (const animation of animations) {
        animation.pause();
        animation.currentTime = 210;
      }
      const sample = (side) => {
        const style = getComputedStyle(document.documentElement, `::view-transition-${side}(harbor-page)`);
        return { opacity: Number(style.opacity), filter: style.filter, duration: style.animationDuration };
      };
      const group = getComputedStyle(document.documentElement, "::view-transition-group(harbor-page)");
      window.__pageTransitions.push({
        old: sample("old"), new: sample("new"), count: animations.length,
        rootName: getComputedStyle(document.documentElement).viewTransitionName,
        overflow: group.overflow,
        radius: group.borderRadius,
        frameRadius: getComputedStyle(document.querySelector(".workspace-frame")).borderRadius,
      });
      document.documentElement.dataset.blurSampled = "true";
    }).catch((error) => { window.__pageTransitions.push({ error: String(error) }); document.documentElement.dataset.blurSampled = "true"; });
    return transition;
  };
});
const entrance = async (selector, action) => {
  await page.evaluate(() => { window.__pageTransitions = []; delete document.documentElement.dataset.blurSampled; });
  await action();
  await page.waitForSelector(selector);
  await page.waitForFunction(() => document.documentElement.dataset.blurSampled === "true");
  const result = await page.evaluate(() => window.__pageTransitions.at(-1));
  assert.equal(result.rootName, "none", "chrome must remain live outside the page snapshot");
  assert.equal(result.overflow, "hidden", "page blur must be clipped to the content frame");
  assert.equal(result.radius, result.frameRadius, "snapshot must follow the rounded content frame");
  assert.equal(result.count, 2, "both page snapshots should animate");
  for (const side of [result.old, result.new]) {
    assert.equal(side.duration, "0.42s");
    assert(side.opacity > 0 && side.opacity < 1, "both views should overlap");
    assert(parseFloat(side.filter.replace("blur(", "")) > 2, "both views should visibly blur");
  }
  await page.evaluate(async () => {
    document.getAnimations().filter((animation) =>
      ["page-blur-in", "page-blur-out"].includes(animation.animationName) ||
      animation.animationName?.includes("view-transition"),
    ).forEach((animation) => animation.finish());
    await new Promise(requestAnimationFrame);
  });
};
const newTask = () =>
  page.click(
    '#harbor-sidebar [data-sidebar="menu-button"]:has-text("New task")',
  );
const openChat = (title) =>
  page.click(
    `#harbor-sidebar [data-sidebar="menu-sub-button"]:has-text("${title}")`,
  );
const createChat = async (title) => {
  const composer = '[role="textbox"][aria-label="Describe a new task"]';
  await page.fill(composer, title);
  await page.waitForSelector('button[aria-label="Start task"]:enabled');
  await entrance(".chat-layout", () => page.press(composer, "Enter"));
};
const switchChat = async (title, action, motion = true) => {
  const before = await page.evaluate(() => window.__transitionStarts);
  await page.evaluate(() => {
    const content = document.querySelector(".main-content");
    const previous = content.querySelector('[data-slot="message-scroller-viewport"]');
    window.__chatSwitchGaps = 0;
    window.__firstChatFrame = null;
    window.__watchChatSwitch = new MutationObserver(() => {
      if (!content.querySelector(".conversation-scroll-frame"))
        window.__chatSwitchGaps++;
      const view = content.querySelector('[data-slot="message-scroller-viewport"]');
      if (!view || view === previous || window.__firstChatFrame) return;
      const bounds = view.getBoundingClientRect();
      window.__firstChatFrame = {
        gap: view.scrollHeight - view.clientHeight - view.scrollTop,
        blank: [...view.querySelectorAll('[data-virtual-mounted="false"]')].some(row => {
          const rect = row.getBoundingClientRect();
          return rect.bottom > bounds.top && rect.top < bounds.bottom;
        }),
      };
    });
    window.__watchChatSwitch.observe(content, { childList: true, subtree: true });
  });
  if (motion) await entrance(".conversation-scroll-frame", action);
  else await action();
  await page.waitForFunction(
    (title) =>
      document.title.startsWith(title) &&
      !!document.querySelector(".conversation-scroll-frame"),
    title,
  );
  const result = await page.evaluate(() => {
    window.__watchChatSwitch.disconnect();
    return {
      gaps: window.__chatSwitchGaps,
      firstFrame: window.__firstChatFrame,
      animation: getComputedStyle(document.querySelector(".chat-main")).animationName,
    };
  });
  assert.equal(result.gaps, 0, "a cached chat switch must keep a transcript mounted");
  assert.ok(Math.abs(result.firstFrame.gap) < 2, "the first frame opens at the bottom");
  assert.equal(result.firstFrame.blank, false, "visible messages are ready on the first frame");
  assert.equal(result.animation, "none", "no extra fade on the transcript");
  assert.equal(await page.evaluate(() => window.__transitionStarts), before + Number(motion));
};
const seedLongChat = async (image = false) => {
  await page.waitForSelector(".conversation-scroll-frame");
  await page.evaluate(async (image) => {
    await window.__harborFixture.longTranscript({ image });
    await window.__harborFixture.complete();
  }, image);
  await page.waitForFunction(
    () => document.querySelectorAll(".transcript-turn").length >= 120,
  );
};
await createChat("First transition chat");
await seedLongChat();
await entrance(".home-page", newTask);
await entrance(".chat-layout", () => openChat("First transition chat"));
await entrance(".home-page", newTask);
await createChat("Second transition chat");
await seedLongChat(true);
await switchChat("First transition chat", () => openChat("First transition chat"));
// Simulate a saved image gaining its final height after the initial layout.
const gapAfterResize = await page.evaluate(async () => {
  const view = document.querySelector('[data-slot="message-scroller-viewport"]');
  const last = [...view.querySelectorAll(".transcript-turn")].at(-1);
  await new Promise(requestAnimationFrame);
  last.style.minHeight = `${view.clientHeight * 3}px`;
  await new Promise(requestAnimationFrame);
  return view.scrollHeight - view.clientHeight - view.scrollTop;
});
assert.ok(Math.abs(gapAfterResize) < 2, "saved content resizes without a scroll animation");
const starts = await page.evaluate(async () => {
  const view = document.querySelector('[data-slot="message-scroller-viewport"]');
  view.dispatchEvent(new WheelEvent("wheel", { deltaY: -320, bubbles: true }));
  view.scrollTop -= 320;
  await new Promise(requestAnimationFrame);
  // Nearby rows can finish measuring as the reader scrolls up.
  window.__readingPosition = { view, gap: view.scrollHeight - view.clientHeight - view.scrollTop };
  return window.__transitionStarts;
});
await openChat("First transition chat");
assert.ok(await page.evaluate(() => {
  const { view, gap } = window.__readingPosition;
  return view.isConnected && gap > 300 &&
    Math.abs(view.scrollHeight - view.clientHeight - view.scrollTop - gap) < 2;
}), "reselecting the open chat preserves the reader's position");
assert.equal(await page.evaluate(() => window.__transitionStarts), starts,
  "reselecting the open chat must not start a transition");
await switchChat("Second transition chat", () =>
  page.click('button[aria-label="Back · ⌘ ["]'),
);
await switchChat("First transition chat", () =>
  page.click('button[aria-label="Forward · ⌘ ]"]'),
);
await page.cdp("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-reduced-motion", value: "reduce" }],
});
await switchChat("Second transition chat", () => openChat("Second transition chat"), false);
await page.cdp("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-reduced-motion", value: "no-preference" }],
});
await entrance(".home-page", newTask);
await entrance(".chat-layout", () =>
  page.click('button[aria-label="Back · ⌘ ["]'),
);
await entrance(".home-page", () =>
  page.click('button[aria-label="Forward · ⌘ ]"]'),
);
await page.cdp("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-reduced-motion", value: "reduce" }],
});
const transitionCount = await page.evaluate(() => window.__pageTransitions.length);
for (const [selector, action] of [
  [".chat-layout", () => openChat("First transition chat")],
  [".home-page", newTask],
]) {
  await action();
  await page.waitForSelector(selector);
  assert.equal(await page.evaluate(() => window.__pageTransitions.length), transitionCount,
    "reduced motion should bypass snapshot animations");
}
console.log("Passed: same-chat clicks, chat blur, first frame at the bottom, back/forward, and reduced motion.");
if (!globalThis.HARBOR_QA_SPACE) await task.finish({ keep: [] });
