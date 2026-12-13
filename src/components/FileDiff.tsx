import { useMemo } from "react";
import { FileDiff } from "./ui/file-diff";
import {
  fileChangeLines,
  fileDiffLanguage,
  trimContext,
  type FilePatch,
  type FileDiffHunk,
} from "@/lib/file-diff";

/** Harbor event adapter; the vendored FileDiff remains independent of ACP. */
export function FileChange({
  filename,
  before,
  after,
  expanded,
}: {
  filename: string;
  before?: string | null;
  after?: string | null;
  /** Show whole hunks. The review pane scrolls as one column. */
  expanded?: boolean;
}) {
  // Only a real before/after diff has distant context to drop; an unknown
  // side is all context and shows whole.
  const hunks = useMemo(() => {
    const lines = fileChangeLines(before, after);
    return before === undefined || after === undefined
      ? [{ lines, oldStart: 1, newStart: 1 }]
      : trimContext(lines);
  }, [before, after]);
  return (
    <div className="file-change">
      {hunks.map((hunk, index) => (
        <FileDiff
          key={index}
          filename={filename}
          language={fileDiffLanguage(filename)}
          expanded={expanded}
          {...hunk}
        />
      ))}
      {before === undefined && (
        <p className="file-change-note">Previous contents unavailable.</p>
      )}
      {after === undefined && (
        <p className="file-change-note">Updated contents unavailable.</p>
      )}
    </div>
  );
}

/** Read snapshots share the file panel, with one line gutter and no diff UI. */
export function FileRead({
  filename,
  text,
  start = 1,
}: {
  filename: string;
  text: string;
  start?: number;
}) {
  const snapshot = useMemo(() => {
    const plain = text.replace(/^```[^\n]*\n([\s\S]*?)\n```\s*$/, "$1");
    const rows = plain === "" ? [] : plain.replace(/\n$/, "").split("\n");
    const hasLineHeader =
      rows.length > 1 &&
      /^Showing lines \d+-\d+ of \d+(?:\b.*)?$/.test(rows[0]);
    const body = hasLineHeader ? rows.slice(1) : rows;
    const numbered = body.map((row) =>
      hasLineHeader
        ? /^\s*(\d+):(?: (.*)|())$/.exec(row)
        : /^\s*(\d+)(?:\t|→)(.*)$/.exec(row),
    );
    const first = Number(numbered[0]?.[1]);
    const hasNumbers =
      numbered.length > 0 &&
      numbered.every(
        (match, index) => match && Number(match[1]) === first + index,
      );
    const sourceRows = hasLineHeader && hasNumbers ? body : rows;
    return {
      start: hasNumbers ? first : start,
      lines: sourceRows.map((row, index) => ({
        kind: "context" as const,
        text: hasNumbers ? (numbered[index]![2] ?? "") : row,
      })),
    };
  }, [text, start]);
  return (
    <div className="file-change">
      <FileDiff
        filename={filename}
        mode="read"
        lines={snapshot.lines}
        language={fileDiffLanguage(filename)}
        newStart={snapshot.start}
      />
    </div>
  );
}

function Hunk({
  filename,
  hunk,
  split,
  expanded,
}: {
  filename: string;
  hunk: FileDiffHunk;
  split: boolean;
  expanded?: boolean;
}) {
  const language = fileDiffLanguage(filename);
  // Each side numbers its own lines: the old file on the left, the new on the right.
  return split ? (
    <div className="file-diff-split">
      <FileDiff
        filename={filename}
        label="Before"
        gutter="old"
        language={language}
        lines={hunk.lines.filter((line) => line.kind !== "add")}
        oldStart={hunk.oldStart}
        expanded={expanded}
        note="No previous content."
      />
      <FileDiff
        filename={filename}
        label="After"
        gutter="new"
        language={language}
        lines={hunk.lines.filter((line) => line.kind !== "remove")}
        newStart={hunk.newStart}
        expanded={expanded}
        note="Content removed."
      />
    </div>
  ) : (
    <FileDiff
      filename={filename}
      language={language}
      expanded={expanded}
      {...hunk}
    />
  );
}

export function FilePatchDiff({
  patch,
  split = false,
  expanded,
}: {
  patch: FilePatch;
  split?: boolean;
  expanded?: boolean;
}) {
  return (
    <div className="file-change">
      {patch.hunks.length ? (
        patch.hunks.map((hunk, index) => (
          <Hunk
            key={index}
            filename={patch.filename}
            hunk={hunk}
            split={split}
            expanded={expanded}
          />
        ))
      ) : (
        <FileDiff filename={patch.filename} lines={[]} note={patch.note} />
      )}
      {patch.hunks.length > 0 && patch.note && (
        <p className="file-change-note">{patch.note}</p>
      )}
    </div>
  );
}
