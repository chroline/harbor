import { array, record, str, toolImageSource, type Tool } from "./protocol";

// Only known text envelopes are unwrapped; transport objects are never dumped.
export function resultText(value: unknown): string[] {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === "object" && parsed !== null)
        return resultText(parsed);
    } catch {
      /* Plain text is already displayable. */
    }
    return value.trim() ? [value] : [];
  }
  if (Array.isArray(value)) return value.flatMap(resultText);
  const block = record(value);
  if (block.type === "text" && typeof block.text === "string")
    return block.text.trim() ? [block.text] : [];
  if (block.type === "tool_reference" && typeof block.tool_name === "string")
    return [block.tool_name];
  if (block.type === "content" || Array.isArray(block.content))
    return resultText(block.content);
  if (typeof block.error === "string") return [block.error];
  if (typeof record(block.error).message === "string")
    return [str(record(block.error).message)];
  if (Object.keys(block).length && !block.type) return [JSON.stringify(block)];
  return [];
}

/** Dedicated receipt view: scheduling mechanics do not belong in the activity UI. */
export function wakeupPresentation(tool: Tool) {
  if (
    (tool.name || tool.title).toLowerCase() !== "schedulewakeup" ||
    !["completed", "pending", "in_progress"].includes(tool.status)
  )
    return undefined;
  const receipt = [
    ...resultText(tool.rawOutput),
    ...resultText(tool.content),
  ].join("\n");
  const time =
    /Next wakeup scheduled for ((?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d)\b/.exec(
      receipt,
    )?.[1];
  const seconds = record(tool.rawInput).delaySeconds;
  let delay: string | undefined;
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0) {
    const total = Math.round(seconds);
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;
    delay =
      [
        hours && `${hours} hr`,
        minutes && `${minutes} min`,
        (rest || !total) && `${rest} sec`,
      ]
        .filter(Boolean)
        .join(" ") + " delay";
  }
  return {
    title:
      tool.status === "completed"
        ? `Wakeup scheduled${time ? ` for ${time}` : ""}`
        : "Scheduling wakeup",
    delay,
  };
}

const unfence = (text: string) =>
  text.replace(/^```[^\n]*\n([\s\S]*?)\n```\s*$/, "$1").trim();

/** Use explicit tool identity and file operations, never infer an operation from its title. */
export function toolActivityKind(tool: Tool): string {
  const name = tool.name?.toLowerCase();
  if (name === "write" || name === "write_file") return "write";
  if (name === "edit" || name === "edit_file" || name === "multiedit")
    return "edit";
  if (
    (name === "exec_command" || name === "read_file") &&
    tool.kind === "read" &&
    (tool.locations?.some((location) =>
      /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(location.path),
    ) ||
      /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(
        str(record(tool.rawInput).Path),
      ))
  )
    return "skill";
  const diffs = tool.content
    .map(record)
    .filter((block) => block.type === "diff");
  if (diffs.length)
    return diffs.every(
      (diff) => diff.oldText === null || record(diff._meta).kind === "add",
    )
      ? "write"
      : "edit";
  return tool.kind;
}

// Leading verbs in a provider's title: [gerund, past]. Matched on any form so
// "read", "Read", and "Reading" all land on the same row label.
const VERBS: Record<string, [string, string]> = {
  read: ["Reading", "Read"],
  write: ["Writing", "Wrote"],
  edit: ["Editing", "Edited"],
  delete: ["Deleting", "Deleted"],
  search: ["Searching", "Searched"],
  fetch: ["Fetching", "Fetched"],
  list: ["Listing", "Listed"],
  run: ["Running", "Ran"],
};
const VERB_FORMS = new Map(
  Object.values(VERBS).flatMap((forms) =>
    forms.map((form) => [form.toLowerCase(), forms] as const),
  ),
);
// The base verb ("edit") and irregular pasts share the verb's forms.
for (const [base, forms] of Object.entries(VERBS)) VERB_FORMS.set(base, forms);

/** Activity-row label: gerund while the tool runs ("Reading x"), past tense after ("Read x"). */
export function toolActivityLabel(tool: Tool): string {
  const { title, command, commandInTitle } = toolPresentation(tool);
  const running =
    ["pending", "in_progress"].includes(tool.status) &&
    tool.workCompletedAt === undefined;
  // These providers' tools have no verb of their own: "skill", "execute".
  const name = (tool.name || tool.title)
    .toLowerCase()
    .replace(/^mcp__opencode__/, "");
  if (name === "skill") {
    const input = record(tool.rawInput);
    const id = str(input.id) || str(input.skill);
    return `${running ? "Loading" : "Loaded"} skill${id ? ` ${id}` : ""}`;
  }
  // Code Mode's JavaScript sandbox, not the shell.
  if (name === "execute") return running ? "Running code" : "Ran code";
  const [first, ...rest] = title.split(" ");
  // "edit: file.ts" is the same verb; the colon only separated it from the file.
  const forms = VERB_FORMS.get(first.toLowerCase().replace(/:$/, ""));
  if (forms) return [forms[running ? 0 : 1], ...rest].join(" ");
  // A bare command has no verb of its own.
  if (tool.kind === "execute" && command && commandInTitle)
    return `${running ? "Running" : "Ran"} ${title}`;
  return title;
}

/** Files a finished tool changed: its diffs, or the content a write created. */
export function toolFileChanges(tool: Tool): Record<string, unknown>[] {
  if (tool.status !== "completed") return [];
  const name = (tool.name || tool.title).toLowerCase();
  const diffs = tool.content
    .map(record)
    .filter(
      (c) =>
        c.type === "diff" &&
        (typeof c.newText === "string" ||
          typeof c.oldText === "string" ||
          c.newText === null),
    );
  if (diffs.length)
    return name === "write_file"
      ? diffs.map((diff) =>
          diff.oldText === undefined && typeof diff.newText === "string"
            ? { ...diff, oldText: null }
            : diff,
        )
      : diffs;
  const input = record(tool.rawInput);
  const inputPath = input.file_path ?? input.path ?? input.Path;
  const inputContent = input.content ?? input.Content;
  return (name === "write" || name === "write_file") &&
    typeof inputPath === "string" &&
    typeof inputContent === "string"
    ? [
        {
          path: inputPath,
          ...(name === "write_file" &&
          input.Overwrite !== true &&
          input.Append !== true
            ? { oldText: null }
            : {}),
          newText: inputContent,
        },
      ]
    : [];
}

export function toolPresentation(tool: Tool) {
  const input = record(tool.rawInput);
  const response = record(tool.claudeCode?.toolResponse);
  const name = (tool.name || tool.title).toLowerCase();
  const command =
    str(input.command) ||
    str(input.cmd) ||
    str(input.CommandLine) ||
    tool.command ||
    "";
  const cwd = command ? str(input.cwd) || undefined : undefined;
  const action = record(input.action);
  const searchAction = tool.kind === "search" && action.type === "search";
  const openAction = tool.kind === "search" && action.type === "openPage";
  const queries = searchAction
    ? array(action.queries).filter(
        (query): query is string => typeof query === "string",
      )
    : [];
  if (searchAction && !queries.length && str(action.query))
    queries.push(str(action.query));
  const url = openAction ? str(action.url) : undefined;
  const path =
    str(input.file_path) ||
    str(input.path) ||
    str(input.Path) ||
    tool.locations?.[0]?.path;
  const start =
    typeof input.offset === "number"
      ? input.offset
      : typeof input.StartLine === "number"
        ? input.StartLine
        : tool.locations?.[0]?.line;
  const end =
    start !== undefined && typeof input.limit === "number"
      ? start + input.limit - 1
      : typeof input.EndLine === "number"
        ? input.EndLine
        : undefined;
  const location = path
    ? `${path}${start !== undefined ? `:${start}${end !== undefined ? `–${end}` : ""}` : ""}`
    : undefined;
  const success = tool.status === "completed";
  // Titles come from the provider. Never maintain a tool-name → UI-label map.
  const suppliedDescription =
    str(input.description) || tool.description || str(response.description);
  const suppliedTitle = suppliedDescription || tool.title || tool.name || "";
  const inlineSkill = name === "skill" ? str(input.skill) : "";
  const readFilename =
    tool.kind === "read" && path ? path.split(/[\\/]/).at(-1) : undefined;
  const inlineContext =
    inlineSkill || (!searchAction && !openAction ? str(input.query) : "");
  let title =
    inlineContext && !suppliedTitle.includes(inlineContext)
      ? `${suppliedTitle} ${inlineContext}`
      : readFilename && !suppliedTitle.includes(readFilename)
        ? `${suppliedDescription || tool.name || suppliedTitle} ${readFilename}`
        : suppliedTitle;
  if (
    name === "exec_command" &&
    tool.kind === "read" &&
    path &&
    !suppliedDescription
  )
    title = tool.title.includes(path)
      ? tool.title.replace(
          path,
          /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(path)
            ? path.split(/[/\\]/).slice(-2).join("/")
            : path.split(/[/\\]/).at(-1)!,
        )
      : title;
  const antigravityFileVerb = (
    { read_file: "Read", write_file: "Write", edit_file: "Edit" } as Record<
      string,
      string
    >
  )[name];
  if (
    antigravityFileVerb &&
    path &&
    !suppliedDescription &&
    /^File\s+/.test(tool.title)
  ) {
    const shortPath =
      name === "read_file" &&
      /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(path)
        ? path.split(/[/\\]/).slice(-2).join("/")
        : path.split(/[/\\]/).at(-1)!;
    title = `${antigravityFileVerb} ${shortPath}`;
  }
  const changedFiles = tool.content
    .map(record)
    .filter((block) => block.type === "diff" && typeof block.path === "string");
  if (
    changedFiles.length &&
    !suppliedDescription &&
    !changedFiles.some((file) =>
      title.includes(str(file.path).split(/[/\\]/).at(-1)!),
    )
  )
    title = `${title}: ${changedFiles.map((file) => str(file.path).split(/[/\\]/).at(-1)).join(", ")}`;
  // Keep the provider's action label; move long search terms/URLs into the disclosure.
  if ((queries.length || url) && title.includes(": "))
    title = title.slice(0, title.indexOf(": "));
  const task =
    str(input.prompt) ||
    str(input.Prompt) ||
    str(response.prompt) ||
    (["subagenthandback", "spawn_agent", "send_message"].includes(name)
      ? str(input.message)
      : "") ||
    queries.join("\n\n") ||
    undefined;
  const context = !inlineSkill ? str(input.skill) || undefined : undefined;
  // Hide successful transport receipts rather than replacing them with invented prose.
  const suppressResult =
    success &&
    (["skill", "subagenthandback"].includes(name) ||
      (["agent", "task"].includes(name) && response.isAsync === true));
  const texts = suppressResult ? [] : resultText(tool.content);
  const rawTexts = suppressResult ? [] : resultText(tool.rawOutput);
  const output: string[] = [];
  // Structured content is the provider's preferred representation of the result.
  // Fall back to raw text only when no formatted text exists.
  for (const text of tool.status === "failed"
    ? [...texts, ...rawTexts]
    : texts.length
      ? texts
      : rawTexts) {
    const cleaned = tool.kind === "execute" ? unfence(text) : text;
    if (!output.some((previous) => unfence(previous) === unfence(cleaned)))
      output.push(cleaned);
  }
  if (success && ["write", "write_file", "edit", "edit_file"].includes(name)) {
    for (let i = output.length - 1; i >= 0; i--) {
      if (
        /^(File (created|updated|written) successfully|Successfully (wrote|updated)|\(file state is current)/i.test(
          output[i].trim(),
        )
      )
        output.splice(i, 1);
    }
  }
  const binaryImagePattern =
    /^Showing binary file of type image\/(?:png|jpe?g|gif|webp)$/i;
  const imageSource =
    success &&
    tool.kind === "read" &&
    path &&
    !tool.content.some(toolImageSource) &&
    output.some((text) => binaryImagePattern.test(text.trim()))
      ? path
      : undefined;
  const references = [
    ...new Set(
      array(tool.rawOutput).flatMap((value) => {
        const block = record(value);
        return block.type === "tool_reference" &&
          typeof block.tool_name === "string"
          ? [block.tool_name]
          : [];
      }),
    ),
  ];
  const visibleOutput = output.filter(
    (text) =>
      !(imageSource && binaryImagePattern.test(text.trim())) &&
      !references.some(
        (reference) => text === reference || text === `Tool: ${reference}`,
      ),
  );
  const parameters = Object.fromEntries(
    Object.entries(input).filter(([key, value]) => {
      if (key === "description" && value === suppliedTitle) return false;
      if (key === "skill" && inlineSkill) return false;
      if (key === "query" && value === inlineContext) return false;
      if (command && ["command", "cmd", "CommandLine"].includes(key))
        return false;
      if (cwd && key === "cwd") return false;
      if ((searchAction || openAction) && ["action", "query"].includes(key))
        return false;
      if (
        path &&
        [
          "file_path",
          "path",
          "Path",
          "offset",
          "limit",
          "StartLine",
          "EndLine",
          "ByteOffset",
        ].includes(key)
      )
        return false;
      if (task && ["prompt", "Prompt", "message"].includes(key) && value === task)
        return false;
      if (context && ["skill", "query"].includes(key) && value === context)
        return false;
      return true;
    }),
  );
  const wakeup = wakeupPresentation(tool);
  const unwrappedCommand = command?.match(
    /^(?:\S*\/)?(?:bash|zsh|sh) -[a-z]*c (["'])([\s\S]*)\1$/,
  )?.[2];
  return {
    title: wakeup?.title || title,
    wakeup,
    command,
    commandInTitle: command === title || unwrappedCommand === title,
    cwd,
    url,
    path,
    start,
    location,
    imageSource,
    task,
    context,
    output: visibleOutput,
    references,
    parameters,
  };
}
