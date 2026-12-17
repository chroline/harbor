// Run with Vite: ego-browser nodejs < tests/toaster-browser.mjs
const assert = (await import("node:assert/strict")).default;
const task = await taskSpace(globalThis.HARBOR_QA_SPACE ?? "Harbor Affect toaster QA");
const page = task.page("p1");
const main = async (fn) => (await page.cdp("Runtime.evaluate", {
  expression: `(${fn.toString()})()`, returnByValue: true, awaitPromise: true,
})).result.value;
await page.goto("http://127.0.0.1:1420/tests/ui.html?empty");
await page.waitForSelector('button[aria-label="Start task"]');
assert.equal(await page.evaluate(() => document.querySelector('.topbar-notification-button, .notification-menu')), null);
await main(() => window.__harborFixture.notification(
  "Harbor-owned agent messaging has not passed live acceptance for this provider installation. Ordinary chats remain available."
));
await page.waitForSelector('.ui-tsc__toast[data-type="error"]');
await page.waitForFunction(() => document.querySelector(".ui-tsc__toast")?.style.opacity === "1");
const errorLayout = await page.evaluate(() => {
  const card = document.querySelector(".ui-tsc__card");
  const title = card.querySelector(".ui-tsc__title").getBoundingClientRect();
  return [...card.querySelectorAll(".ui-tsc__icon, .ui-tsc__close")].map(control => ({
    offset: control.getBoundingClientRect().top - title.top,
    translate: getComputedStyle(control).translate,
  }));
});
assert.equal(errorLayout.length, 2);
for (const control of errorLayout) {
  assert.ok(Math.abs(control.offset) < 0.5);
  // An unresolved percentage top in WebKit must never leave a negative translation.
  assert.equal(control.translate, "none");
}
assert.equal(await page.evaluate(() => document.querySelectorAll('.app-error-banner').length), 0);
const first = await page.evaluate(() => document.querySelector('.ui-tsc__toast').dataset.toastId);
await main(() => window.__harborFixture.notification("Could not reconnect to the agent"));
await page.waitForFunction(() => document.querySelector('.ui-tsc__copy:not(.ui-tsc__ghost)')?.textContent.includes("Could not reconnect"));
assert.equal(await page.evaluate(() => document.querySelectorAll('.ui-tsc__toast:not([data-removing])').length), 1);
assert.equal(await page.evaluate(() => document.querySelector('.ui-tsc__toast').dataset.toastId), first);
await page.click('button[aria-label="Dismiss notification"]', { label: "Dismiss the application error" });
await page.waitForSelector('.ui-tsc__toast:not([data-removing])', {state:"detached"});
await page.fill('[role="textbox"][aria-label="Describe a new task"]', "Notification test chat");
await page.waitForSelector('button[aria-label="Start task"]:enabled');
await page.press('[role="textbox"][aria-label="Describe a new task"]', "Enter");
await page.waitForSelector('[role="textbox"][aria-label="Message your agent"]');
await page.focus('[role="textbox"][aria-label="Message your agent"]');
await main(() => window.__harborFixture.notification("Keyboard dismissal check"));
await page.waitForSelector('.ui-tsc__toast:not([data-removing])');
await page.keyboard.press("F8");
assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('ui-tsc__toast')), true);
await page.keyboard.press("Escape");
await page.waitForSelector('.ui-tsc__toast:not([data-removing])', {state:"detached"});
assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), "textbox");
await page.click('#harbor-sidebar [data-sidebar="menu-button"]:has-text("New task")');
await page.waitForSelector('[role="textbox"][aria-label="Describe a new task"]');
await main(async () => {
  const saved=window.__harborFixture.snapshot();
  saved.data.sessions[0].status="working";
  await window.__harborFixture.restore(saved);
});
await main(async () => {
  const saved=window.__harborFixture.snapshot();
  saved.data.sessions[0].status="completed";
  await window.__harborFixture.restore(saved);
});
await page.waitForSelector('.ui-tsc__toast[data-type="success"]:not([data-removing])');
await main(async () => {
  const saved=window.__harborFixture.snapshot();
  saved.data.sessions[0].status="needs_input";
  await window.__harborFixture.restore(saved);
});
await page.waitForSelector('.ui-tsc__toast[data-type="warning"]:not([data-removing])');
assert.equal(await page.evaluate(() => document.querySelectorAll('.ui-tsc__toast:not([data-removing])').length), 1);
await page.click('loc=role:button[name="Open chat"]');
await page.waitForSelector('[role="textbox"][aria-label="Message your agent"]');
assert.equal(await page.evaluate(() => document.querySelectorAll('.ui-tsc__toast[data-type="warning"]:not([data-removing])').length), 0);
if (await page.evaluate(() => !!document.querySelector('.ui-tsc__toast[data-type="error"]:not([data-removing])'))) {
  await page.click('button[aria-label="Dismiss notification"]');
}
// Exercise the original public promise API in the real app's default stack.
await main(async () => {
  const {toast}=await import('/src/components/ui/toaster.tsx');
  toast.promise(new Promise(resolve => {window.__resolveToast=resolve;}), {
    loading:"Exporting report",success:"Report exported",error:"Export failed"
  }, {id:"qa-export",duration:60000});
});
await page.waitForSelector('.ui-tsc__toast[data-type="loading"]');
await main(() => window.__resolveToast());
await page.waitForSelector('.ui-tsc__toast[data-toast-id="qa-export"][data-type="success"]');
await main(async () => {
  const {toast}=await import('/src/components/ui/toaster.tsx');
  toast.warning("Agent needs your input", {
    description: "Review the implementation plan before the agent continues.",
    action: { label: "Review", onClick: () => {} },
    duration: 60000,
  });
  toast.error("Could not sync the workspace because the connection to the agent was interrupted during the update",{duration:Infinity});
});
await page.waitForFunction(() => document.querySelectorAll('.ui-tsc__toast:not([data-removing])').length === 3);
await page.hover('.ui-tsc__toast[data-type="error"]');
await page.waitForSelector('.ui-tsc[data-expanded]');
await page.cdp("Emulation.setDeviceMetricsOverride",{width:1100,height:760,deviceScaleFactor:1,mobile:false});
await page.hover('.ui-tsc__toast[data-type="error"]');
await page.waitForFunction(() => !document.querySelector('.ui-tsc').getAnimations({subtree:true}).some(a => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity));
const titleAlignment = await page.evaluate(() => {
  const measure = (type) => {
    const toast = document.querySelector(`.ui-tsc__toast[data-type="${type}"]`);
    const icon = toast.querySelector(".ui-tsc__icon").getBoundingClientRect();
    const card = toast.querySelector(".ui-tsc__card").getBoundingClientRect();
    const timer = toast.querySelector(".ui-tsc__timer")?.getBoundingClientRect();
    const body = toast.querySelector(".ui-tsc__desc")?.getBoundingClientRect();
    const title = toast.querySelector(".ui-tsc__title");
    const rect = title.getBoundingClientRect();
    const controls = toast.querySelectorAll(".ui-tsc__action, .ui-tsc__close");
    return {
      controlOffsets: Array.from(controls, (control) => {
        const box = control.getBoundingClientRect();
        return (box.top + box.bottom - icon.top - icon.bottom) / 2;
      }),
      topOffset: rect.top - icon.top,
      titleGap: rect.top - card.top,
      bottomGap: (timer?.top ?? card.bottom) - (body ?? rect).bottom,
      topGap: icon.top - card.top,
      timerGap: timer ? timer.top - icon.bottom : null,
      centerOffset: (rect.top + rect.bottom - icon.top - icon.bottom) / 2,
      height: rect.height,
      lineHeight: parseFloat(getComputedStyle(title).lineHeight),
    };
  };
  return { wrapped: measure("error"), withBody: measure("warning"), single: measure("success") };
});
assert.ok(titleAlignment.wrapped.height > 2 * titleAlignment.wrapped.lineHeight);
assert.ok(Math.abs(titleAlignment.wrapped.topOffset) < 0.5);
assert.equal(titleAlignment.withBody.controlOffsets.length, 2);
assert.ok(titleAlignment.withBody.controlOffsets.every(offset => Math.abs(offset) < 0.5));
const rem = await page.evaluate(() =>
  parseFloat(getComputedStyle(document.documentElement).fontSize)
);
for (const { titleGap, bottomGap } of Object.values(titleAlignment)) {
  assert.ok(titleGap >= 0.875 * rem - 0.5);
  assert.ok(Math.abs(titleGap - bottomGap) < 0.5);
}
for (const { titleGap } of [titleAlignment.withBody, titleAlignment.wrapped]) {
  assert.ok(Math.abs(titleGap - 0.875 * rem) < 0.5);
}
assert.ok(Math.abs(titleAlignment.single.centerOffset) < 0.5);
assert.ok(titleAlignment.single.topGap > 0);
assert.ok(Math.abs(titleAlignment.single.topGap - titleAlignment.single.timerGap) < 0.5);
const readSurfaces = () => page.evaluate(() => {
  const surface = (selector) => {
    const style = getComputedStyle(document.querySelector(selector));
    return [style.backgroundColor, style.backdropFilter, style.boxShadow];
  };
  return {
    notification: surface('.ui-tsc__card'),
    sidebar: surface('#harbor-sidebar [data-sidebar="sidebar"]'),
  };
});
const dark = await readSurfaces();
assert.deepEqual(dark.notification, dark.sidebar);
console.log(await page.screenshot({path:"/tmp/harbor-affect-toaster-dark.png"}));
await main(() => {document.documentElement.classList.remove("dark");document.documentElement.classList.add("light");});
const light = await readSurfaces();
assert.deepEqual(light.notification, light.sidebar);
assert.notEqual(light.notification[0], dark.notification[0]);
await page.hover('.ui-tsc__toast[data-type="error"]');
await page.waitForFunction(() => !document.querySelector('.ui-tsc').getAnimations({subtree:true}).some(a => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity));
console.log(await page.screenshot({path:"/tmp/harbor-affect-toaster-light.png"}));
await page.cdp("Emulation.setDeviceMetricsOverride",{width:390,height:760,deviceScaleFactor:1,mobile:false});
assert.equal(await page.evaluate(() => {
  const r=document.querySelector('.ui-tsc').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth;
}),true);
console.log("Passed: app error replacement/dismissal, F8/Escape and focus return, automatic completion and input alerts with Open chat, promise morph, stacking/expansion, title alignment, light/dark colors, and narrow gutters.");
if (!globalThis.HARBOR_QA_SPACE) await task.finish({keep:[]});
