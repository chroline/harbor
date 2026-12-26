import { getAdapter } from "@/adapters";
import { expect, it } from "vitest";
import {
  resultText,
  toolActivityKind,
  toolActivityLabel,
  toolFileChanges,
  toolPresentation,
  wakeupPresentation,
} from "./tool-presentation";
import type { Tool } from "./protocol";
const tool = (patch: Partial<Tool> = {}): Tool => ({
  id: "root:tool",
  sequence: 1,
  sessionId: "root",
  title: "Tool",
  kind: "other",
  status: "completed",
  content: [],
  rawInput: null,
  rawOutput: null,
  ...patch,
});
const content = (text: string) => ({
  type: "content",
  content: { type: "text", text },
});
it("uses command descriptions and displays the output only once", () => {
  const result = toolPresentation(
    tool({
      name: "Bash",
      kind: "execute",
      title: "cat wiki.md",
      rawInput: {
        command: "cat wiki.md",
        description: "Read the architecture",
      },
      content: [
        content("```console\nArchitecture\n```"),
        content("Architecture"),
      ],
      rawOutput: "Architecture",
    }),
  );
  expect(result.title).toBe("Read the architecture");
  expect(result.command).toBe("cat wiki.md");
  expect(result.output).toEqual(["Architecture"]);
});
it("shows read paths and ranges from input and locations", () => {
  expect(
    toolPresentation(
      tool({
        name: "Read",
        rawInput: { file_path: "src/workflow.ts", offset: 20, limit: 8 },
      }),
    ).location,
  ).toBe("src/workflow.ts:20–27");
  expect(
    toolPresentation(
      tool({ name: "Read", locations: [{ path: "src/a.ts", line: 5 }] }),
    ).location,
  ).toBe("src/a.ts:5");
});
it("unwraps supported text and error envelopes and preserves structured results as JSON", () => {
  expect(
    resultText({
      role: "toolResult",
      content: [{ type: "text", text: "result" }],
    }),
  ).toEqual(["result"]);
  expect(resultText({ error: { message: "Permission denied" } })).toEqual([
    "Permission denied",
  ]);
  expect(resultText('{"internalId":"secret","routing":{}}')).toEqual([
    '{"internalId":"secret","routing":{}}',
  ]);
  expect(resultText({ arbitrary: "hidden" })).toEqual([
    '{"arbitrary":"hidden"}',
  ]);
});
it("uses worker response metadata without transport details", () => {
  const result = toolPresentation(
    tool({
      name: "Agent",
      providerResponse: {
        description: "Map validator flows",
        prompt: "Investigate confirmation",
        isAsync: true,
        agentId: "hidden",
      },
      rawOutput: "agentId: hidden",
    }),
  );
  expect(result.title).toBe("Map validator flows");
  expect(result.task).toBe("Investigate confirmation");
  expect(result).not.toHaveProperty("summary");
  expect(result.output).toEqual([]);
});
it.each(["Skill", "ToolSearch", "SubagentHandback", "custom_tool"])(
  "preserves the provider title for %s without inventing a label",
  (name) => {
    const result = toolPresentation(
      tool({
        name,
        title: name,
        rawInput: {
          skill: "frontend-design",
          query: "linear issue create",
          message: "Report",
        },
      }),
    );
    expect(result.title).toBe(
      name === "Skill"
        ? "Skill frontend-design"
        : `${name} linear issue create`,
    );
    expect(result).not.toHaveProperty("summary");
  },
);
it("uses supplied descriptions verbatim for any tool, with title and name fallbacks", () => {
  expect(
    toolPresentation(
      tool({
        title: "custom_tool",
        rawInput: { description: "Provider authored description" },
      }),
    ).title,
  ).toBe("Provider authored description");
  expect(
    toolPresentation(tool({ title: "Provider title", name: "custom_tool" }))
      .title,
  ).toBe("Provider title");
  expect(toolPresentation(tool({ title: "", name: "custom_tool" })).title).toBe(
    "custom_tool",
  );
});
it("keeps failures for bookkeeping tools instead of a success summary", () => {
  for (const name of [
    "Skill",
    "ScheduleWakeup",
    "ToolSearch",
    "SubagentHandback",
    "Agent",
  ]) {
    const result = toolPresentation(
      tool({ name, status: "failed", rawOutput: { error: "Request failed" } }),
    );
    expect(result.output).toEqual(["Request failed"]);
    expect(result).not.toHaveProperty("summary");
  }
});
it("preserves provider tool references verbatim without generating a summary", () => {
  const result = toolPresentation(
    tool({
      name: "ToolSearch",
      rawInput: { query: "linear issue" },
      rawOutput: [
        { type: "tool_reference", tool_name: "mcp__linear__create_issue" },
      ],
    }),
  );
  expect(result).not.toHaveProperty("summary");
  expect(result.context).toBeUndefined();
  expect(result.title).toBe("Tool linear issue");
  expect(result.output).toEqual([]);
  expect(result.references).toEqual(["mcp__linear__create_issue"]);
});
it("retains useful results and a readable fallback title for unknown tools", () => {
  expect(
    toolPresentation(
      tool({
        title: "inspect_resource",
        rawOutput: [{ type: "text", text: "Resource found" }],
      }),
    ),
  ).toMatchObject({ title: "inspect_resource", output: ["Resource found"] });
});

it("preserves JSON file contents supplied as a text result", () => {
  expect(
    toolPresentation(
      tool({
        name: "Read",
        content: [content('{"version":1,"enabled":true}')],
      }),
    ).output,
  ).toEqual(['{"version":1,"enabled":true}']);
});
it("keeps an error from raw output even when formatted content contains progress text", () => {
  expect(
    toolPresentation(
      tool({
        status: "failed",
        content: [content("Connecting…")],
        rawOutput: { error: "Connection refused" },
      }),
    ).output,
  ).toEqual(["Connecting…", "Connection refused"]);
});

it("keeps the provider skill title and supplied skill name together without duplicating details", () => {
  for (const title of [
    "Load skill",
    "Load skill frontend-design",
    "Load skill: frontend-design",
  ]) {
    const result = toolPresentation(
      tool({ name: "Skill", title, rawInput: { skill: "frontend-design" } }),
    );
    expect(result.title).toBe(
      title === "Load skill" ? "Load skill frontend-design" : title,
    );
    expect(result.context).toBeUndefined();
    expect(result.parameters).toEqual({});
  }
});

it("includes the actual filename in generic read titles without inventing a tool label", () => {
  expect(
    toolPresentation(
      tool({
        name: "Read",
        title: "Read File",
        kind: "read",
        rawInput: {
          file_path: "services/core/src/flows/confirm-issue/workflow.ts",
        },
      }),
    ).title,
  ).toBe("Read workflow.ts");
  expect(
    toolPresentation(
      tool({
        name: "Read",
        title: "Read src/workflow.ts",
        kind: "read",
        rawInput: { file_path: "src/workflow.ts" },
      }),
    ).title,
  ).toBe("Read src/workflow.ts");
  expect(
    toolPresentation(
      tool({
        name: "Read",
        title: "Read File",
        kind: "read",
        rawInput: {
          file_path: "src/workflow.ts",
          description: "Inspect confirmation flow",
        },
      }),
    ).title,
  ).toBe("Inspect confirmation flow workflow.ts");
});

it("special-cases wakeups without inventing a time or hiding failures", () => {
  const claude = getAdapter("claude").descriptor.scheduledWait;
  const withoutContract = tool({ name: "ScheduleWakeup" });
  expect(wakeupPresentation(withoutContract)).toBeUndefined();
  expect(
    wakeupPresentation(withoutContract, getAdapter("codex").descriptor.scheduledWait),
  ).toBeUndefined();
  expect(
    wakeupPresentation(
      tool({
        name: "ScheduleWakeup",
        rawInput: { delaySeconds: 1200 },
        rawOutput:
          "Next wakeup scheduled for 12:06:00 (in 1233s). Internal instructions.",
      }),
      claude,
    ),
  ).toEqual({ title: "Wakeup scheduled for 12:06:00", delay: "20 min delay" });
  expect(
    wakeupPresentation(
      tool({
        name: "ScheduleWakeup",
        rawInput: { delaySeconds: 90 },
        status: "in_progress",
      }),
      claude,
    ),
  ).toEqual({ title: "Scheduling wakeup", delay: "1 min 30 sec delay" });
  expect(
    wakeupPresentation(
      tool({
        name: "ScheduleWakeup",
        rawInput: { delaySeconds: -1 },
        rawOutput: "Changed receipt format",
      }),
      claude,
    ),
  ).toEqual({ title: "Wakeup scheduled", delay: undefined });
  const failed = tool({
    name: "ScheduleWakeup",
    status: "failed",
    rawOutput: { error: "Scheduling unavailable" },
  });
  expect(wakeupPresentation(failed, claude)).toBeUndefined();
  expect(toolPresentation(failed).output).toEqual(["Scheduling unavailable"]);
});

it("labels activity rows with a gerund while running and past tense after", () => {
  const read = (status: Tool["status"]) =>
    toolActivityLabel(
      tool({
        name: "read",
        kind: "read",
        status,
        rawInput: { file_path: "/a/b/snapshot.test.ts" },
      }),
    );
  expect(read("in_progress")).toBe("Reading snapshot.test.ts");
  expect(read("completed")).toBe("Read snapshot.test.ts");
  const run = (status: Tool["status"]) =>
    toolActivityLabel(
      tool({
        kind: "execute",
        status,
        title: "pnpm install",
        rawInput: { command: "pnpm install" },
      }),
    );
  expect(run("pending")).toBe("Running pnpm install");
  expect(run("completed")).toBe("Ran pnpm install");
  expect(
    toolActivityLabel(
      tool({ kind: "execute", title: "Install deps", rawInput: { command: "pnpm i" } }),
    ),
  ).toBe("Install deps");
});

it("conjugates a colon-suffixed verb title", () => {
  const edit = (status: Tool["status"]) =>
    toolActivityLabel(tool({ kind: "edit", status, title: "edit: a.test.ts" }));
  expect(edit("in_progress")).toBe("Editing a.test.ts");
  expect(edit("completed")).toBe("Edited a.test.ts");
});

it("labels skill and Code Mode execute rows with a verb", () => {
  const skill = (status: Tool["status"], name = "skill") =>
    toolActivityLabel(
      tool({ name, title: name, status, rawInput: { id: "lemma-linear-workflow" } }),
    );
  expect(skill("in_progress")).toBe("Loading skill lemma-linear-workflow");
  expect(skill("completed")).toBe("Loaded skill lemma-linear-workflow");
  expect(skill("completed", "mcp__opencode__skill")).toBe(
    "Loaded skill lemma-linear-workflow",
  );
  const run = (status: Tool["status"]) =>
    toolActivityLabel(tool({ name: "execute", title: "execute", status }));
  expect(run("in_progress")).toBe("Running code");
  expect(run("completed")).toBe("Ran code");
});

it("normalizes Google Antigravity tool inputs and write_file activity kinds", () => {
  expect(
    toolActivityKind(
      tool({
        name: "write_file",
        kind: "edit",
        content: [{ type: "diff", path: "/repo/hello.txt", newText: "hello\n" }],
      }),
    ),
  ).toBe("write");
  const presented = toolPresentation(
    tool({
      name: "run_command",
      kind: "execute",
      status: "completed",
      title: 'rg -n "shell-card-radius" src/index.css',
      rawInput: {
        CommandLine: 'rg -n "shell-card-radius" src/index.css',
        WaitMsBeforeAsync: 5000,
        NotificationTimeoutSeconds: 30,
        IsDaemon: false,
        toolSummary: "Check theme CSS variables",
      },
    }),
  );
  expect(presented.title).toBe("Check theme CSS variables");
  expect(presented.command).toBe('rg -n "shell-card-radius" src/index.css');
  expect(presented.commandInTitle).toBe(false);
  expect(presented.parameters).toEqual({});
  expect(
    toolActivityLabel(
      tool({
        name: "run_command",
        kind: "execute",
        status: "in_progress",
        title: 'rg -n "shell-card-radius" src/index.css',
        rawInput: {
          CommandLine: 'rg -n "shell-card-radius" src/index.css',
          WaitMsBeforeAsync: 5000,
          toolSummary: "Check theme CSS variables",
        },
      }),
    ),
  ).toBe("Check theme CSS variables");
  expect(
    toolActivityLabel(
      tool({
        name: "run_command",
        kind: "execute",
        status: "completed",
        title: 'rg -n "shell-card-radius" src/index.css',
        rawInput: {
          CommandLine: 'rg -n "shell-card-radius" src/index.css',
          WaitMsBeforeAsync: 5000,
          toolSummary: "Check theme CSS variables",
        },
      }),
    ),
  ).toBe("Check theme CSS variables");
  expect(
    toolActivityLabel(
      tool({
        name: "run_command",
        kind: "execute",
        status: "in_progress",
        title: "npm test",
        rawInput: {
          CommandLine: "npm test",
          WaitMsBeforeAsync: 5000,
          toolSummary: "Run unit tests",
        },
      }),
    ),
  ).toBe("Running unit tests");
  const withoutSummary = toolPresentation(
    tool({
      name: "run_command",
      kind: "execute",
      status: "completed",
      title: "echo hello",
      rawInput: { CommandLine: "echo hello", WaitMsBeforeAsync: 5000 },
    }),
  );
  expect(withoutSummary.command).toBe("echo hello");
  expect(withoutSummary.parameters).toEqual({});
  expect(
    toolActivityLabel(
      tool({
        name: "run_command",
        kind: "execute",
        status: "completed",
        title: "echo hello",
        rawInput: { CommandLine: "echo hello" },
      }),
    ),
  ).toBe("Ran echo hello");
});

it("reads a quoted shell title the way the shell does", () => {
  // Codex titles a shell call with the quoted -c argument, often glued from
  // "…" and '…' pieces. Expected text is what zsh itself produces.
  const argument =
    '"set -eu\nfor p in 1 2; do gh api \\""\'$p" --jq \'"\'.head.sha\'; done\necho \\"\\$HOME\\" \'it\'\\\'\'s\'"';
  const script =
    "set -eu\nfor p in 1 2; do gh api \"$p\" --jq '.head.sha'; done\necho \"$HOME\" 'it'\\''s'";
  const shell = tool({
    kind: "execute",
    status: "completed",
    title: argument,
    rawInput: { command: `/bin/zsh -lc ${argument}` },
  });
  expect(toolPresentation(shell).title).toBe(script);
  expect(toolPresentation(shell).commandInTitle).toBe(true);
  expect(toolActivityLabel(shell)).toBe(`Ran ${script}`);
  // Codex also strips just the outermost pair when the quotes match.
  const stripped = tool({
    kind: "execute",
    title: `echo '"\\$"'x`,
    rawInput: { command: `bash -lc 'echo '"\\$"'x'` },
  });
  expect(toolPresentation(stripped).title).toBe("echo $x");
  // Syntax read differently by the shell keeps the provider's title rather
  // than showing a misreading; a quoted trailing $ is still plain text.
  const titleFor = (argument: string) =>
    toolPresentation(
      tool({
        kind: "execute",
        title: argument,
        rawInput: { command: `bash -lc ${argument}` },
      }),
    ).title;
  for (const argument of [`$'a\\nb'`, `$"a"`, "a\\\nb", '"a\\\nb"'])
    expect(titleFor(argument)).toBe(argument);
  expect(titleFor(`"grep -n "'foo$'`)).toBe("grep -n foo$");
  // Several words are not one -c argument, so the provider's title stands.
  const split = tool({
    kind: "execute",
    title: "'a' 'b'",
    rawInput: { command: "bash -c 'a' 'b'" },
  });
  expect(toolPresentation(split).title).toBe("'a' 'b'");
});

it("hides shell control metadata from command parameters across providers", () => {
  expect(
    toolPresentation(
      tool({
        name: "run_command",
        kind: "execute",
        title: "git status",
        rawInput: {
          CommandLine: "git status",
          BypassSandbox: false,
          WaitMsBeforeAsync: 5000,
          toolSummary: "Check git status",
        },
      }),
    ).parameters,
  ).toEqual({});

  expect(
    toolPresentation(
      tool({
        name: "Bash",
        kind: "execute",
        title: "npm test",
        rawInput: {
          command: "npm test",
          description: "Run test suite",
          timeout: 120000,
          run_in_background: false,
        },
      }),
    ).parameters,
  ).toEqual({});

  expect(
    toolPresentation(
      tool({
        kind: "execute",
        title: "Execute `npm test`",
        rawInput: {
          command: "npm test",
          description: "Run test suite",
          variant: "Bash",
          is_background: false,
          block_until_ms: 5000,
          timeout_ms: 30000,
          persistent: false,
        },
      }),
    ),
  ).toMatchObject({
    title: "Run test suite",
    command: "npm test",
    commandInTitle: false,
    parameters: {},
  });

  expect(
    toolPresentation(
      tool({
        name: "shell",
        kind: "execute",
        title: "ls -la",
        rawInput: {
          command: "ls -la",
          cwd: "/repo",
          workdir: "/repo",
          timeout: 25000,
          background: false,
        },
      }),
    ).parameters,
  ).toEqual({});
});

it("formats Google Antigravity file reads, writes, edits, and image reads like Codex", () => {
  const textRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title: "File ../../../repo/src/hello.ts",
    locations: [{ path: "/repo/src/hello.ts" }],
    rawInput: { Path: "/repo/src/hello.ts", StartLine: 2, EndLine: 3 },
    content: [content("Showing lines 2-3 of 4\n2: line two\n3: line three")],
  });
  expect(toolPresentation(textRead)).toMatchObject({
    title: "Read hello.ts",
    path: "/repo/src/hello.ts",
    start: 2,
    location: "/repo/src/hello.ts:2–3",
    parameters: {},
    imageSource: undefined,
  });
  expect(toolActivityLabel({ ...textRead, status: "in_progress" })).toBe(
    "Reading hello.ts",
  );
  expect(toolActivityLabel(textRead)).toBe("Read hello.ts");

  const skillRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title: "File ../../../.agents/skills/github-cli/SKILL.md",
    locations: [{ path: "/home/example/.agents/skills/github-cli/SKILL.md" }],
    rawInput: { Path: "/home/example/.agents/skills/github-cli/SKILL.md" },
  });
  expect(toolActivityKind(skillRead)).toBe("skill");
  expect(toolActivityLabel(skillRead)).toBe("Read github-cli/SKILL.md");

  const imageRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title:
      "File ../../../.gemini/antigravity-cli/brain/session-1/scratch/shots/before-dark-01-changes.png",
    locations: [
      {
        path: "/Users/example/.gemini/antigravity-cli/brain/session-1/scratch/shots/before-dark-01-changes.png",
      },
    ],
    rawInput: {
      Path: "/Users/example/.gemini/antigravity-cli/brain/session-1/scratch/shots/before-dark-01-changes.png",
    },
    rawOutput: "Showing binary file of type image/png",
    content: [content("Showing binary file of type image/png")],
  });
  expect(toolPresentation(imageRead)).toMatchObject({
    title: "Read before-dark-01-changes.png",
    imageSource:
      "/Users/example/.gemini/antigravity-cli/brain/session-1/scratch/shots/before-dark-01-changes.png",
    output: [],
    parameters: {},
  });
  expect(toolActivityLabel(imageRead)).toBe("Read before-dark-01-changes.png");

  const resolvedImageRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title: "File landing/images/home-light.png",
    locations: [{ path: "/repo/landing/images/home-light.png" }],
    rawInput: {
      Path: "/repo/landing/images/home-light.png",
      ImageOptions: { MediaResolution: "medium" },
    },
    rawOutput: "Showing binary file of type image/png (MediaResolution=medium)",
    content: [
      content("Showing binary file of type image/png (MediaResolution=medium)"),
    ],
  });
  expect(toolPresentation(resolvedImageRead)).toMatchObject({
    title: "Read home-light.png",
    imageSource: "/repo/landing/images/home-light.png",
    output: [],
    parameters: {},
  });

  const inlineAndReceiptImageRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title: "File landing/images/chat-light.png",
    locations: [{ path: "/repo/landing/images/chat-light.png" }],
    rawInput: {
      Path: "/repo/landing/images/chat-light.png",
      ImageOptions: { MediaResolution: "high" },
    },
    content: [
      {
        type: "content",
        content: { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
      },
      content("Showing binary file of type image/png (MediaResolution=high)"),
    ],
  });
  expect(toolPresentation(inlineAndReceiptImageRead)).toMatchObject({
    title: "Read chat-light.png",
    imageSource: undefined,
    output: [],
    parameters: {},
  });

  const pdfRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title: "File ../../../docs/spec.pdf",
    rawInput: { Path: "/repo/docs/spec.pdf" },
    content: [
      content("Showing binary file of type application/pdf (Pages 1-10)"),
    ],
  });
  expect(toolPresentation(pdfRead).imageSource).toBeUndefined();
  expect(toolPresentation(pdfRead).output).toEqual([
    "Showing binary file of type application/pdf (Pages 1-10)",
  ]);

  const heicRead = tool({
    name: "read_file",
    kind: "read",
    status: "completed",
    title: "File ../../../photos/IMG_0001.heic",
    rawInput: {
      Path: "/repo/photos/IMG_0001.heic",
      ImageOptions: { MediaResolution: "medium" },
    },
    content: [
      content("Showing binary file of type image/heic (MediaResolution=medium)"),
    ],
  });
  expect(toolPresentation(heicRead).imageSource).toBeUndefined();
  expect(toolPresentation(heicRead).output).toEqual([
    "Showing binary file of type image/heic (MediaResolution=medium)",
  ]);

  const created = tool({
    name: "write_file",
    kind: "edit",
    status: "completed",
    title: "File ../../../repo/created.txt",
    locations: [{ path: "/repo/created.txt" }],
    rawInput: { Path: "/repo/created.txt", Content: "alpha\nbeta\n" },
    rawOutput: {},
    content: [
      { type: "diff", path: "/repo/created.txt", newText: "alpha\nbeta\n" },
    ],
  });
  expect(toolActivityKind(created)).toBe("write");
  expect(toolActivityLabel({ ...created, status: "in_progress" })).toBe(
    "Writing created.txt",
  );
  expect(toolActivityLabel(created)).toBe("Wrote created.txt");
  expect(toolFileChanges(created)).toEqual([
    {
      type: "diff",
      path: "/repo/created.txt",
      oldText: null,
      newText: "alpha\nbeta\n",
    },
  ]);

  const edited = tool({
    name: "edit_file",
    kind: "edit",
    status: "completed",
    title: "File ../../../repo/hello.txt",
    locations: [{ path: "/repo/hello.txt" }],
    rawInput: {
      Path: "/repo/hello.txt",
      Target: "line two",
      Replacement: "line TWO",
    },
    rawOutput: {},
    content: [
      {
        type: "diff",
        path: "/repo/hello.txt",
        oldText: "line one\nline two\n",
        newText: "line one\nline TWO\n",
      },
    ],
  });
  expect(toolActivityKind(edited)).toBe("edit");
  expect(toolActivityLabel({ ...edited, status: "in_progress" })).toBe(
    "Editing hello.txt",
  );
  expect(toolActivityLabel(edited)).toBe("Edited hello.txt");

  const largeWriteWithoutLocations = tool({
    name: "write_file",
    kind: "edit",
    status: "completed",
    title: "File ../../../repo/src/generated.ts",
    rawInput: '{"Path":"/repo/src/generated.ts","Content":"truncated...',
    rawOutput: {},
    content: [
      {
        type: "diff",
        path: "/repo/src/generated.ts",
        newText: "export const ok = true;\n",
      },
    ],
  });
  expect(toolActivityLabel(largeWriteWithoutLocations)).toBe(
    "Wrote generated.ts",
  );
});
