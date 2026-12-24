// With Vite running: ego-browser nodejs < tests/activity-spacing-browser.mjs
const assert = (await import("node:assert/strict")).default;
const task = await taskSpace("Harbor activity spacing regression");
const page = task.page("p1");
await page.goto("http://127.0.0.1:1420/tests/activity-spacing.html");
await page.waitForSelector('button[aria-label="Working..."]');
const gaps = await page.evaluate(() => {
  const rows = [
    document.querySelector(".transcript-assistant p"),
    ...document.querySelectorAll('[data-slot="trace-title"]'),
  ].map((element) => element.getBoundingClientRect());
  return rows.slice(1).map((row, index) => row.top - rows[index].bottom);
});
assert.equal(
  gaps[0],
  gaps[1],
  "Spacing above and below the working heading should match",
);
assert.deepEqual(gaps.slice(2), [8, 8]);
console.log({ gaps, result: "The working heading has equal spacing" });

await page.goto("http://127.0.0.1:1420/tests/activity-spacing.html?reviewers");
await page.waitForSelector('.transcript-activity [role="status"]');
const reviewGaps = await page.evaluate(() => {
  const cards = document.querySelectorAll(".subagent-card");
  const lastCard = cards[cards.length - 1].getBoundingClientRect();
  const progress = document
    .querySelector(".transcript-assistant p")
    .getBoundingClientRect();
  const working = document
    .querySelector('.transcript-activity [role="status"] [data-slot="trace-title"]')
    .getBoundingClientRect();
  // The card's visible outline extends 1px past its box.
  return [progress.top - lastCard.bottom - 1, working.top - progress.bottom];
});
assert.deepEqual(
  reviewGaps,
  [gaps[0], gaps[0]],
  "The reviewer update should have equal spacing on both sides",
);
console.log({ reviewGaps });

await page.goto("http://127.0.0.1:1420/tests/activity-spacing.html?thought");
await page.waitForSelector(".transcript-activity > button");
await page.click(".transcript-activity > button");
await page.waitForFunction(() => {
  const button = document.querySelector('button[aria-label="View reasoning"]');
  return !!button && button.getBoundingClientRect().height > 0;
});
await page.click('button[aria-label="View reasoning"]');
await page.waitForFunction(
  () =>
    document
      .querySelector('button[aria-label="View reasoning"]')
      ?.getAttribute("aria-expanded") === "true" &&
    !!document.querySelector(".transcript-activity .typeset p > code"),
);
const codeSizes = await page.evaluate(() => {
  const style = (selector) => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`Missing ${selector}`);
    const computed = getComputedStyle(element);
    return { fontSize: computed.fontSize, lineHeight: computed.lineHeight };
  };
  const captionToken = (selector) => {
    const element = document.querySelector(selector);
    if (!element) throw new Error(`Missing ${selector}`);
    return getComputedStyle(element).getPropertyValue("--typeset-caption").trim();
  };
  return {
    thoughtInline: style(".transcript-activity .typeset p > code"),
    thoughtHeadingCode: style(".transcript-activity .typeset h3 > code"),
    thoughtBlock: style(".transcript-activity .typeset pre > code"),
    thoughtCaptionToken: captionToken(".transcript-activity .typeset"),
    assistantInline: style(".transcript-assistant .typeset p > code"),
    assistantBlock: style(".transcript-assistant .typeset pre > code"),
    assistantCaptionToken: captionToken(".transcript-assistant .typeset"),
  };
});
assert.deepEqual(
  codeSizes.thoughtInline,
  codeSizes.assistantInline,
  "Inline code in thinking blocks should match chat message inline code",
);
assert.deepEqual(
  codeSizes.thoughtHeadingCode,
  codeSizes.assistantInline,
  "Inline code in thinking block headings should match chat message inline code",
);
assert.deepEqual(
  codeSizes.thoughtBlock,
  codeSizes.assistantBlock,
  "Fenced code in thinking blocks should match chat message fenced code",
);
assert.equal(
  codeSizes.thoughtCaptionToken,
  codeSizes.assistantCaptionToken,
  "Thinking block caption token should match chat message caption token",
);
console.log({ codeSizes });
await task.finish({ keep: [] });
