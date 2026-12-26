import { recordedBehaviors } from "@/adapters";
import { array, record, str, toolImageSource, type Tool } from "./protocol";
import type { ScheduledWaitContract } from "./bindings/ScheduledWaitContract";

const toolFormats = recordedBehaviors.map(({ tools }) => tools);
const codeTools = new Set(toolFormats.flatMap((format) => format.codeTools));
const skillTools = new Set(toolFormats.flatMap((format) => format.skillTools));
const fileInputs = toolFormats.flatMap(({ fileInput }) => fileInput ? [fileInput] : []);
const binaryImageReceipts = fileInputs.flatMap(({ binaryImageReceipt }) =>
  binaryImageReceipt ? [binaryImageReceipt] : [],
);
const hiddenFileInputs = new Set([
  "file_path",
  "path",
  "offset",
  "limit",
  ...toolFormats.flatMap(({ pathInput, fileInput }) => [
    ...(pathInput === null ? [] : [pathInput]),
    ...(fileInput === null
      ? []
      : [fileInput.start, fileInput.end, ...fileInput.hiddenInputs]),
  ]),
]);

function recordedPath(input: Record<string, unknown>) {
  return toolFormats.flatMap(({ pathInput }) => pathInput === null ? [] : [input[pathInput]])
    .find((value) => value !== null && value !== undefined);
}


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
export function matchesScheduledTool(tool: Tool, toolName: string) {
  return (tool.name || tool.title).toLowerCase() === toolName.toLowerCase();
}

export function wakeupPresentation(tool: Tool, contract?: ScheduledWaitContract) {
  if (
    contract?.kind !== "wakeup_receipt" ||
    !matchesScheduledTool(tool, contract.toolName) ||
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
  const seconds = record(tool.rawInput)[contract.secondsField];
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

/**
 * One shell word as the shell reads it, so `"a"'b'` is `ab`; undefined if it
 * is several words or uses syntax not read here ($'…', $"…", line
 * continuations), so the provider's title stands instead of a misreading.
 */
function shellWord(text: string): string | undefined {
  let word = "";
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return undefined;
      word += text.slice(i + 1, end);
      i = end;
    } else if (char === '"') {
      for (i++; text[i] !== '"'; i++) {
        if (i >= text.length) return undefined;
        if (text[i] === "\\" && text[i + 1] === "\n") return undefined;
        if (text[i] === "\\" && /["\\$`]/.test(text[i + 1])) i++;
        word += text[i];
      }
    } else if (char === "\\") {
      if (text[i + 1] === "\n") return undefined;
      word += text[++i] ?? "";
    } else if (char === "$" && /['"]/.test(text[i + 1])) return undefined;
    else if (/\s/.test(char)) return undefined;
    else word += char;
  }
  return word;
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
    toolFormats.some(({ skillReadTools }) => name !== undefined && skillReadTools.includes(name)) &&
    tool.kind === "read" &&
    (tool.locations?.some((location) =>
      /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(location.path),
    ) ||
      /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(
        str(recordedPath(record(tool.rawInput))),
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
  const fullName = (tool.name || tool.title).toLowerCase();
  const prefix = toolFormats.map(({ namePrefix }) => namePrefix)
    .find((value) => value !== null && fullName.startsWith(value));
  const name = prefix ? fullName.slice(prefix.length) : fullName;
  if (skillTools.has(name)) {
    const input = record(tool.rawInput);
    const id = str(input.id) || str(input.skill);
    return `${running ? "Loading" : "Loaded"} skill${id ? ` ${id}` : ""}`;
  }
  // Code Mode's JavaScript sandbox, not the shell.
  if (codeTools.has(name)) return running ? "Running code" : "Ran code";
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
  const inputPath = input.file_path ?? input.path ?? recordedPath(input);
  const inputContent = input.content ?? fileInputs.map((fields) => input[fields.content]).find((value) => value != null);
  const overwritesOrAppends = fileInputs.some((fields) => input[fields.overwrite] === true || input[fields.append] === true);
  return (name === "write" || name === "write_file") &&
    typeof inputPath === "string" &&
    typeof inputContent === "string"
    ? [
        {
          path: inputPath,
          ...(name === "write_file" && !overwritesOrAppends
            ? { oldText: null }
            : {}),
          newText: inputContent,
        },
      ]
    : [];
}

export function toolPresentation(tool: Tool) {
  const input = record(tool.rawInput);
  const response = record(tool.providerResponse);
  const name = (tool.name || tool.title).toLowerCase();
  const command =
    str(input.command) ||
    str(input.cmd) ||
    toolFormats.map(({ commandInput }) => commandInput === null ? "" : str(input[commandInput])).find(Boolean) ||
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
  const changedFiles = tool.content
    .map(record)
    .filter((block) => block.type === "diff" && typeof block.path === "string");
  const path =
    str(input.file_path) ||
    str(input.path) ||
    str(recordedPath(input)) ||
    tool.locations?.[0]?.path ||
    (changedFiles.length === 1 ? str(changedFiles[0].path) : undefined);
  const declaredStart = fileInputs.map((fields) => input[fields.start]).find((value) => typeof value === "number");
  const declaredEnd = fileInputs.map((fields) => input[fields.end]).find((value) => typeof value === "number");
  const start =
    typeof input.offset === "number"
      ? input.offset
      : declaredStart ?? tool.locations?.[0]?.line;
  const end =
    start !== undefined && typeof input.limit === "number"
      ? start + input.limit - 1
      : declaredEnd;
  const location = path
    ? `${path}${start !== undefined ? `:${start}${end !== undefined ? `–${end}` : ""}` : ""}`
    : undefined;
  const success = tool.status === "completed";
  // Titles come from the provider. Never maintain a tool-name → UI-label map.
  const suppliedDescription =
    str(input.description) ||
    toolFormats
      .map(({ descriptionInput }) =>
        descriptionInput === null ? "" : str(input[descriptionInput]).trim(),
      )
      .find(Boolean) ||
    tool.description ||
    str(response.description);
  const suppliedTitle = suppliedDescription || tool.title || tool.name || "";
  const inlineSkill = skillTools.has(name) ? str(input.skill) : "";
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
    toolFormats.some(({ skillsViaCommand }) => name === skillsViaCommand) &&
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
  const genericFileVerb = fileInputs.map((fields) => fields.genericTitleVerbs[name]).find(Boolean);
  if (
    genericFileVerb &&
    path &&
    !suppliedDescription &&
    /^File\s+/.test(tool.title)
  ) {
    const shortPath =
      name === "read_file" &&
      /[/\\]skills[/\\][^/\\]+[/\\]SKILL\.md$/.test(path)
        ? path.split(/[/\\]/).slice(-2).join("/")
        : path.split(/[/\\]/).at(-1)!;
    title = `${genericFileVerb} ${shortPath}`;
  }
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
    toolFormats.map(({ promptInput }) => promptInput === null ? "" : str(input[promptInput])).find(Boolean) ||
    str(response.prompt) ||
    (toolFormats.some(({ messageTools }) => messageTools.includes(name))
      ? str(input.message)
      : "") ||
    queries.join("\n\n") ||
    undefined;
  const context = !inlineSkill ? str(input.skill) || undefined : undefined;
  // Hide successful transport receipts rather than replacing them with invented prose.
  const suppressResult =
    success &&
    (skillTools.has(name) ||
      toolFormats.some(({ hideCompletedOutput, hideAsyncOutput }) =>
        hideCompletedOutput.includes(name) ||
        (response.isAsync === true && hideAsyncOutput.includes(name)),
      ));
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
  const isBinaryImageReceipt = (text: string) =>
    success &&
    tool.kind === "read" &&
    binaryImageReceipts.some((pattern) => pattern.test(text.trim()));
  const hasContentImage = tool.content.some(toolImageSource);
  const imageSource =
    path && !hasContentImage && output.some(isBinaryImageReceipt)
      ? path
      : undefined;
  const hasDisplayedImage = Boolean(imageSource || hasContentImage);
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
      !(hasDisplayedImage && isBinaryImageReceipt(text)) &&
      !references.some(
        (reference) => text === reference || text === `Tool: ${reference}`,
      ),
  );
  const parameters = Object.fromEntries(
    Object.entries(input).filter(([key, value]) => {
      if (
        (key === "description" ||
          toolFormats.some(({ descriptionInput }) => key === descriptionInput)) &&
        str(value).trim() === suppliedTitle
      )
        return false;
      if (key === "skill" && inlineSkill) return false;
      if (key === "query" && value === inlineContext) return false;
      if (
        command &&
        (key === "command" ||
          key === "cmd" ||
          toolFormats.some(
            ({ commandInput, hiddenCommandInputs }) =>
              key === commandInput || hiddenCommandInputs.includes(key),
          ))
      )
        return false;
      if (cwd && key === "cwd") return false;
      if ((searchAction || openAction) && ["action", "query"].includes(key))
        return false;
      if (path && hiddenFileInputs.has(key)) return false;
      if (task && (key === "prompt" || key === "message" || toolFormats.some(({ promptInput }) => key === promptInput)) && value === task)
        return false;
      if (context && ["skill", "query"].includes(key) && value === context)
        return false;
      return true;
    }),
  );
  const shellArgument = command?.match(
    /^(?:\S*\/)?(?:bash|zsh|sh) -[a-z]*c ([\s\S]+)$/,
  )?.[1];
  const script = shellArgument && shellWord(shellArgument);
  // Codex titles a shell call with its -c argument, still quoted or with only
  // the outermost quotes removed; show what the shell will actually run.
  if (script && [shellArgument, shellArgument.slice(1, -1)].includes(title))
    title = script;
  return {
    title,
    command,
    commandInTitle: command === title || script === title,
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
