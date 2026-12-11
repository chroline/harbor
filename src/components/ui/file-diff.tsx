"use client";

// Ported from the public demo's file-diff-DIyTJuPT.js on 2026-10-27.
// https://kobra.systems/components/file-diff
// Original DOM, classes, numbering, change runs, and token rendering retained.
// Harbor adaptations: TypeScript types, local imports, and px → rem dimensions.
// Review-pane additions: a path that keeps the file name when it truncates, a
// side label and single number column for split views, full-height bodies, and
// an in-card note for changes with no lines.
import { useMemo } from "react";
import { Code } from "@/lib/icons";
import { rem } from "@/lib/units";
import { cn } from "@/lib/utils";
import { highlightCode, INK } from "@/lib/file-diff-highlight";
import "../file-diff.css";

export type DiffLine = { kind: "context" | "add" | "remove"; text: string };

export function numberLines(lines: DiffLine[], oldStart = 1, newStart = 1) {
  let old = oldStart;
  let next = newStart;
  return lines.map((line) => ({
    ...line,
    old: line.kind === "add" ? null : old++,
    new: line.kind === "remove" ? null : next++,
  }));
}

export function changeRuns(lines: DiffLine[]) {
  const runs: { kind: DiffLine["kind"]; count: number }[] = [];
  for (const { kind } of lines) {
    const last = runs.at(-1);
    if (last?.kind === kind) last.count += 1;
    else runs.push({ kind, count: 1 });
  }
  return runs;
}

const ROW = {
  context: { tint: "", mark: "", glyph: "" },
  add: { tint: "bg-success/8", mark: "text-success", glyph: "+" },
  remove: { tint: "bg-destructive/8", mark: "text-destructive", glyph: "-" },
};
const STRIPE = {
  context: "",
  add: "bg-success",
  remove:
    "bg-[repeating-linear-gradient(45deg,var(--destructive)_0_2px,transparent_2px_4px)] opacity-80",
};

export type FileDiffProps = {
  filename: string;
  lines: DiffLine[];
  language?: string;
  oldStart?: number;
  newStart?: number;
  className?: string;
  mode?: "diff" | "read";
  showHeader?: boolean;
  /** Names one side of a split view, e.g. "Before". Shown beside the path. */
  label?: string;
  /** Which line numbers a diff shows. A split side shows only its own. */
  gutter?: "both" | "old" | "new";
  /** Show every line instead of scrolling after ten. */
  expanded?: boolean;
  /** Explains a change with no lines, such as a binary file or a rename. */
  note?: string;
};

// Longer snippets scroll instead of pushing the conversation down.
const MAX_VISIBLE_LINES = 10;

/** The directory gives way first, so a narrow heading still names the file. */
function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/");
  const text = "truncate font-mono text-xs text-foreground";
  if (cut <= 0)
    return (
      <span dir="auto" title={path} className={cn(text, "min-w-0")}>
        {path}
      </span>
    );
  // The name does not shrink while the directory has width left: any shrink,
  // even a fraction of a pixel, would put an ellipsis on it.
  return (
    <span title={path} className="file-diff-path flex min-w-0">
      {/* Room for one letter and the ellipsis, so "s…/name" still reads as a path. */}
      <span dir="auto" className={cn(text, "min-w-[2ch]")}>
        {path.slice(0, cut)}
      </span>
      <span dir="auto" className={cn(text, "max-w-[calc(100%-2ch)] shrink-0")}>
        {path.slice(cut)}
      </span>
    </span>
  );
}

export function FileDiff({
  filename,
  lines,
  language = "ts",
  oldStart = 1,
  newStart = 1,
  className,
  mode = "diff",
  showHeader = true,
  label,
  gutter = "both",
  expanded = false,
  note,
}: FileDiffProps) {
  const numbered = useMemo(
    () => numberLines(lines, oldStart, newStart),
    [lines, oldStart, newStart],
  );
  const runs = useMemo(() => changeRuns(lines), [lines]);
  const tokens = useMemo(
    () => highlightCode(lines.map((line) => line.text).join("\n"), language),
    [lines, language],
  );
  // Nothing was compared, so the note stands in for the counts and the body.
  const explained = lines.length === 0 && !!note;
  const showOld = mode === "diff" && gutter !== "new";
  const showNew = mode !== "diff" || gutter !== "old";
  const digits = Math.max(
    2,
    ...numbered
      .flatMap((line) => [showOld ? (line.old ?? 0) : 0, showNew ? (line.new ?? 0) : 0])
      .map((n) => String(n).length),
  );
  const added = lines.filter((line) => line.kind === "add").length;
  const removed = lines.filter((line) => line.kind === "remove").length;
  // One side of a split counts only its own lines, and says nothing at zero.
  const oneSided = mode === "diff" && gutter !== "both";
  const countNew = showNew && !(oneSided && added === 0);
  const countOld = showOld && !(oneSided && removed === 0);

  return (
    <figure
      data-slot="file-diff"
      data-mode={mode}
      data-language={language}
      aria-label={showHeader ? undefined : filename}
      className={cn(
        "overflow-hidden rounded-xl border bg-card text-card-foreground [--diff-line:1.25rem]",
        className,
      )}
    >
      {showHeader && (
        <figcaption className="file-diff-heading flex items-center gap-2 border-b px-3 py-1.5">
          <Code
            size={rem(13)}
            strokeWidth={1.8}
            aria-hidden
            className="shrink-0 text-muted-foreground"
          />
          <FilePath path={filename} />
          {label && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {label}
            </span>
          )}
          {mode === "diff" && !explained && (countNew || countOld) && (
            <>
              <span
                aria-hidden
                className="ms-auto flex h-4 shrink-0 items-center gap-1.5 text-xs tabular-nums"
              >
                {countNew && (
                  <span dir="ltr" className="text-success">
                    +{added}
                  </span>
                )}
                {countOld && (
                  <span dir="ltr" className="text-destructive">
                    -{removed}
                  </span>
                )}
              </span>
              <span className="sr-only">
                {[countNew && `${added} added`, countOld && `${removed} removed`]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            </>
          )}
        </figcaption>
      )}
      {/* One scroller for both axes, so the line numbers move with the code
          vertically. They stay at the left edge when scrolling sideways; the
          +/- marks scroll away with the code. */}
      {explained ? (
        <p className="file-diff-note px-3 py-2 text-xs text-muted-foreground">
          {note}
        </p>
      ) : (
      <div
        dir="ltr"
        className="flex items-start overflow-auto"
        style={
          expanded
            ? undefined
            : {
                maxHeight: `calc(${MAX_VISIBLE_LINES} * var(--diff-line) + 1rem)`,
              }
        }
      >
        <div className="sticky left-0 z-10 flex shrink-0 bg-card">
        {mode === "diff" && (
          <div aria-hidden className="file-diff-rail w-1.5 shrink-0 py-2">
            {runs.map(({ kind, count }, index) => (
              <div
                key={index}
                style={{ height: `calc(${count} * var(--diff-line))` }}
                className={cn("bg-clip-content py-px pl-0.5", STRIPE[kind])}
              />
            ))}
          </div>
        )}
        <div
          aria-hidden
          data-slot="file-diff-gutter"
          style={{ "--line-number-digits": `${digits}ch` } as React.CSSProperties}
          className="shrink-0 py-2 font-code text-[0.75rem] leading-5 text-muted-foreground/70 select-none"
        >
          {numbered.map((line, index) => (
            <div key={index} className={cn("flex", ROW[line.kind].tint)}>
              <span className="flex gap-2 border-r pr-2 pl-2.5">
                {showOld && (
                  <span className="file-diff-line-number">{line.old}</span>
                )}
                {showNew && (
                  <span className="file-diff-line-number">{line.new}</span>
                )}
              </span>
            </div>
          ))}
        </div>
        </div>
        {mode === "diff" && (
          <div
            aria-hidden
            data-slot="file-diff-marks"
            className="shrink-0 py-2 font-code text-[0.75rem] leading-5 select-none"
          >
            {numbered.map((line, index) => (
              <div
                key={index}
                className={cn(
                  "h-(--diff-line) min-w-[1ch] px-2.5",
                  ROW[line.kind].tint,
                  ROW[line.kind].mark,
                )}
              >
                {ROW[line.kind].glyph}
              </div>
            ))}
          </div>
        )}
        {/* Not a scroller itself: a nested scroller would move apart from the numbers. */}
        <pre className="min-w-0 flex-1 py-2 font-code text-[0.75rem] leading-5">
          <code
            className={cn(
              "block w-max min-w-full font-code",
              `language-${language}`,
            )}
          >
            {numbered.map((line, index) => (
              <div
                key={index}
                className={cn(
                  "pr-4 pl-2",
                  ROW[line.kind].tint,
                  line.kind === "context" && "text-muted-foreground",
                )}
              >
                {line.kind === "context" ? null : (
                  <span className="sr-only select-none">
                    {line.kind === "add" ? "Added: " : "Removed: "}
                  </span>
                )}
                {tokens[index]?.map((token, tokenIndex) => (
                  <span
                    key={tokenIndex}
                    className={
                      token.token &&
                      (mode === "read" || line.kind !== "context")
                        ? INK[token.token]
                        : undefined
                    }
                  >
                    {token.text}
                  </span>
                ))}
                {"\n"}
              </div>
            ))}
          </code>
        </pre>
      </div>
      )}
    </figure>
  );
}
