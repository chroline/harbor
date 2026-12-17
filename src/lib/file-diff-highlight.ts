// Ported from Kobra's public code-block-CAebJ4Tj.js, used by its FileDiff demo.
import { parser } from "@lezer/javascript";
import { tagHighlighter, highlightTree, tags } from "@lezer/highlight";

type Token = { text: string; token?: string };

const parsers: Record<string, typeof parser | null> = {
  ts: parser.configure({ dialect: "ts" }),
  tsx: parser.configure({ dialect: "ts jsx" }),
  js: parser,
  json: parser.configure({ top: "SingleExpression" }),
  jsx: parser.configure({ dialect: "jsx" }),
  sh: null,
  bash: null,
  zsh: null,
};

const SHELL_LANGUAGES = new Set(["sh", "bash", "zsh"]);

const SHELL_KEYWORDS = new Set([
  "if",
  "then",
  "else",
  "elif",
  "fi",
  "for",
  "in",
  "do",
  "done",
  "while",
  "until",
  "case",
  "esac",
  "function",
  "export",
  "local",
  "readonly",
  "declare",
  "unset",
  "return",
  "exit",
  "break",
  "continue",
  "shift",
  "trap",
  "eval",
  "exec",
  "source",
  "true",
  "false",
]);

function highlightShell(code: string) {
  const tokens: Token[] = [];
  const push = (text: string, token?: string) => {
    if (!text) return;
    const prev = tokens.at(-1);
    if (!token && prev && !prev.token) prev.text += text;
    else tokens.push(token ? { text, token } : { text });
  };

  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const prev = i === 0 ? "" : code[i - 1];

    if (ch === "#" && (i === 0 || /[\s;|&(]/.test(prev))) {
      const end = code.indexOf("\n", i);
      const next = end === -1 ? code.length : end;
      push(code.slice(i, next), "comment");
      i = next;
      continue;
    }

    if (ch === "'") {
      const end = code.indexOf("'", i + 1);
      const next = end === -1 ? code.length : end + 1;
      push(code.slice(i, next), "string");
      i = next;
      continue;
    }

    if (ch === '"') {
      let next = i + 1;
      while (next < code.length) {
        if (code[next] === "\\") next += 2;
        else if (code[next] === '"') {
          next += 1;
          break;
        } else next += 1;
      }
      const end = Math.min(next, code.length);
      push(code.slice(i, end), "string");
      i = end;
      continue;
    }

    if (ch === "$") {
      const match = /^\$(?:\{[^}\n]*\}|[A-Za-z_][A-Za-z0-9_]*|[0-9?*@#$-])/.exec(
        code.slice(i),
      );
      if (match) {
        push(match[0], "keyword");
        i += match[0].length;
        continue;
      }
    }

    const two = code.slice(i, i + 2);
    if (
      two === "&&" ||
      two === "||" ||
      two === ">>" ||
      two === "<<" ||
      two === ">&" ||
      two === "<&"
    ) {
      push(two, "keyword");
      i += 2;
      continue;
    }
    if (ch === "|" || ch === ";" || ch === ">" || ch === "<") {
      push(ch, "keyword");
      i += 1;
      continue;
    }

    if (/[0-9]/.test(ch) && (i === 0 || /[\s;|&<>(=]/.test(prev))) {
      const match = /^\d+(?=$|[\s;|&<>)\],])/.exec(code.slice(i));
      if (match) {
        push(match[0], "number");
        i += match[0].length;
        continue;
      }
    }

    if (/[A-Za-z_]/.test(ch) && (i === 0 || /[\s;|&<>(]/.test(prev))) {
      const match = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(code.slice(i));
      if (match) {
        const after = code[i + match[0].length] ?? "";
        const isBoundary = after === "" || /[\s;|&<>)]/.test(after);
        push(
          match[0],
          isBoundary && SHELL_KEYWORDS.has(match[0]) ? "keyword" : undefined,
        );
        i += match[0].length;
        continue;
      }
    }

    push(ch);
    i += 1;
  }

  return splitLines(tokens);
}

const style = tagHighlighter([
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    class: "comment",
  },
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.controlKeyword,
      tags.operatorKeyword,
      tags.self,
    ],
    class: "keyword",
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp],
    class: "string",
  },
  { tag: [tags.number, tags.bool, tags.null, tags.escape], class: "number" },
]);

export const INK: Record<string, string> = {
  comment: "text-muted-foreground",
  keyword: "text-info",
  string: "text-success",
  number: "text-warning",
};

function splitLines(tokens: Token[]) {
  const lines: Token[][] = [[]];
  for (const token of tokens) {
    for (const [index, text] of token.text.split("\n").entries()) {
      if (index > 0) lines.push([]);
      if (text !== "") lines.at(-1)!.push({ text, token: token.token });
    }
  }
  return lines;
}

export function highlightCode(code: string, language: string) {
  if (SHELL_LANGUAGES.has(language)) return highlightShell(code);
  const languageParser = parsers[language];
  if (!languageParser) return splitLines([{ text: code }]);
  const tree = languageParser.parse(code);
  const tokens: Token[] = [];
  let position = 0;
  highlightTree(tree, style, (from, to, token) => {
    if (from > position) tokens.push({ text: code.slice(position, from) });
    tokens.push({ text: code.slice(from, to), token });
    position = to;
  });
  if (position < code.length) tokens.push({ text: code.slice(position) });
  return splitLines(tokens);
}
