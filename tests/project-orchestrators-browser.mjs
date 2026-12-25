// Run with Vite: ego-browser nodejs < tests/project-orchestrators-browser.mjs
const assert = (await import("node:assert/strict")).default;
const task = await createTaskSpace(globalThis.HARBOR_QA_SPACE ?? "Harbor project startup");
const page = task.page("p1");
const origin = globalThis.HARBOR_QA_URL ?? "http://127.0.0.1:1420";
await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
await page.goto(`${origin}/tests/ui.html`);
await page.waitForFunction(() => !!window.__harborFixture && !location.search);
const providers = await page.evaluate(() => window.__harborFixture.snapshot().data.providers.map(p => p.id));
assert.ok(providers.length);
for (const provider of providers) {
  const url = `${origin}/tests/ui.html?project-provider=${encodeURIComponent(provider)}`;
  await page.cdp("Emulation.setDeviceMetricsOverride",{width:1380,height:900,deviceScaleFactor:1,mobile:false});
  await page.goto(url);
  await page.waitForFunction(id => !location.search.includes("unverified-project") && window.__harborFixture?.snapshot().data.installedProviderIds?.[0] === id, provider);
  await page.waitForSelector('loc=css:[aria-label="Projects"] button:has-text("UI test repository")');
  await page.click('loc=css:[aria-label="Projects"] button:has-text("UI test repository")');
  await page.waitForSelector('text="I\'m ready to help with UI test repository. What would you like to work on?"');
  await page.waitForFunction(() => !document.querySelector(".mode-picker-trigger"));
  const initial = await page.evaluate(() => window.__harborFixture.snapshot());
  assert.equal(initial.calls.filter(c => c.command === "start_project").length,1);
  assert.equal(initial.calls.filter(c => c.command === "send_prompt").length,0);
  assert.equal(initial.events.filter(e => e.kind === "project_start").length,1);
  assert.equal(initial.events.filter(e => e.kind === "user_message").length,0);
  assert.equal(initial.data.sessions[0].isOrchestrator,true);
  assert.equal(initial.data.sessions[0].providerId, provider);
  const original = initial.data.projects[0].activeOrchestratorSessionId;
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('[aria-label="Workspaces"] button')].some(b => b.textContent.includes("UI test repository"))),false);
  await page.evaluate(() => window.__harborFixture.addProjectWorker("Billing investigator"));
  await page.evaluate(() => window.__harborFixture.addProjectWorker("Invoice query audit", {
    id: "sub-worker",
    parentId: "sidebar-worker",
    status: "completed",
    taskStatus: "Verified SQL invoice totals",
    reply: "Invoice totals match ledger",
  }));
  await page.evaluate(() => window.__harborFixture.addProjectWorker("Stripe webhook check", {
    id: "sub-sub-worker",
    parentId: "sub-worker",
    status: "completed",
    taskStatus: "Confirmed idempotency keys",
    reply: "Webhook replay verified",
  }));
  await page.waitForSelector('loc=role:button[name="Open Billing investigator conversation"]');
  assert.equal(await page.evaluate(() => document.querySelector('[aria-label="Projects"]').textContent.includes("Billing investigator")),false);
  const workerTab = 'loc=role:tab[name="Billing investigator"]';
  const subWorkerTab = 'loc=role:tab[name="Invoice query audit"]';
  const subSubWorkerTab = 'loc=role:tab[name="Stripe webhook check"]';
  const leadTab = 'loc=role:tab[name="UI test repository"]';
  await page.waitForSelector(workerTab);
  await page.waitForSelector(subWorkerTab);
  await page.waitForSelector(subSubWorkerTab);
  await page.waitForFunction(() => document.querySelector(".project-task-card")?.textContent.includes("Checked organization billing"));
  assert.equal(await page.evaluate(() => document.querySelectorAll(".project-task-card").length), 1);
  await page.click('loc=role:button[name="Subagents for Billing investigator, 1 subagent"]');
  await page.waitForSelector('loc=role:button[name="Open Invoice query audit conversation"]');
  await page.click('loc=role:button[name="Subagents for Invoice query audit, 1 subagent"]');
  await page.waitForSelector('loc=role:button[name="Open Stripe webhook check conversation"]');
  await page.click('loc=role:button[name="Open Stripe webhook check conversation"]');
  await page.waitForFunction(() => document.querySelector('[role="tabpanel"]')?.textContent.includes("Webhook replay verified"));
  await page.click('loc=role:button[name="Close Stripe webhook check"]');
  await page.waitForSelector(subSubWorkerTab, {state:"hidden"});
  await page.click('loc=role:button[name="Close Invoice query audit"]');
  await page.waitForSelector(subWorkerTab, {state:"hidden"});
  await page.click(workerTab);
  await page.waitForSelector('loc=css:.project-task-card[data-current="true"]');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.project-task-card[data-current="true"]')).boxShadow), "none");
  await page.click(leadTab);
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("harbor.last-view")).session === id, original);
  await page.click('loc=role:button[name="Close Billing investigator"]');
  await page.waitForSelector(workerTab, {state:"hidden"});
  const busyProject = 'loc=css:[aria-label="Projects"] button[aria-busy="true"]:has-text("UI test repository")';
  await page.evaluate(() => window.__harborFixture.status("working"));
  await page.waitForSelector(busyProject);
  await page.evaluate(() => window.__harborFixture.status("completed"));
  await page.waitForSelector(busyProject, { state: "hidden" });
  await page.click('loc=role:button[name="Open Billing investigator conversation"]');
  await page.waitForFunction(() => document.querySelector('[role="tabpanel"]')?.textContent.includes("Saved project worker findings"));
  await page.waitForSelector('loc=css:button[aria-label="Open Billing investigator conversation"][aria-current="true"]');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("harbor.last-view")).session),"sidebar-worker");
  await page.waitForSelector(leadTab);
  await page.waitForSelector(workerTab);
  await page.click('loc=role:button[name="Close Billing investigator"]');
  await page.waitForSelector(workerTab, {state:"hidden"});
  await page.waitForFunction(id => JSON.parse(localStorage.getItem("harbor.last-view")).session === id, original);

  await page.click('loc=css:[aria-label="Projects"] button:has-text("UI test repository")');
  assert.equal(await page.evaluate(() => window.__harborFixture.snapshot().calls.filter(c=>c.command === "start_project").length),1);
  await page.click('loc=role:button[name="Open sidebar tab"]');
  await page.click('loc=role:menuitem[name="Context"]');
  await page.click('loc=css:[aria-label="Context documents"] button.fluid-action-row:has-text("decisions.md")');
  await page.waitForSelector('text="Billing belongs to organizations. Source: user discussion."');
  await page.click('loc=role:button[name="Open context document in editor"]');
  assert.equal(await page.evaluate(() => window.__harborFixture.snapshot().calls.at(-1).command),"open_project_document");
  if (provider === providers[0]) for (const width of [1380,900]) {
    await page.cdp("Emulation.setDeviceMetricsOverride",{width,height:900,deviceScaleFactor:1,mobile:false});
    for (const theme of ["dark","light"]) {
      await page.evaluate(theme => {document.documentElement.classList.remove("light","dark");document.documentElement.classList.add(theme);},theme);
      await page.screenshot({path:`/tmp/harbor-project-start-${width}-${theme}.png`});
    }
  }
  await page.click('loc=role:button[name="Close Context"]');
  await page.click('loc=role:button[name="Toggle sidebar"]');
  await page.press('loc=css:[aria-label="Projects"] button:has-text("UI test repository")',"Shift+F10");
  await page.click('loc=role:menuitem[name="Start fresh conversation"]');
  await page.waitForFunction(() => window.__harborFixture.snapshot().data.sessions.length === 5);
  await page.waitForSelector('text="I\'m ready to help with UI test repository. What would you like to work on?"');
  const fresh = await page.evaluate(() => window.__harborFixture.snapshot());
  assert.notEqual(fresh.data.projects[0].activeOrchestratorSessionId,original);
  assert.equal(fresh.data.sessions.find(s=>s.id === original).archived,false);
  await page.click('loc=role:button[name="Create project"]');
  await page.fill('loc=role:textbox[name="Project name"]',"Release");
  await page.fill('loc=role:textbox[name="Project instructions"]',"Oversee release planning and remember our decisions.");
  await page.click('loc=role:button[name="Choose workspace"]');
  await page.click('loc=role:menuitemradio[name*="repository"]');
  await page.click('loc=css:[role="dialog"] button[type="submit"]');
  await page.waitForSelector('text="I\'m ready to help with Release. What would you like to work on?"');
  assert.equal(await page.evaluate(() => window.__harborFixture.snapshot().data.projects.find(p=>p.name === "Release").instructions),"Oversee release planning and remember our decisions.");
  const sessions = await page.evaluate(() => window.__harborFixture.snapshot().data.sessions);
  assert.deepEqual(sessions.map(s => s.providerId), Array(6).fill(provider));
  await page.goto(`${url}&unverified-project`);
  await page.waitForFunction(() => location.search.includes("unverified-project") && !!window.__harborFixture);
  await page.click('loc=css:[aria-label="Projects"] button:has-text("UI test repository")');
  await page.waitForSelector('text="Error: Fixture provider support is unverified"');
  assert.equal(await page.evaluate(() => window.__harborFixture.snapshot().data.sessions.length),0);
  console.log(`Project startup and navigation passed for ${provider}`);
}
await task.finish({keep:[]});
