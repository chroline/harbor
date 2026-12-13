import {
  ThinkingIndicator,
  ThinkingIndicatorGlyph,
} from "./ui/thinking-indicator";
import { cssLengthToPixels, rem } from "@/lib/units";
import { ActionList } from "./fluid";
import { TabsSubtle, TabsSubtleItem } from "./ui/tabs-subtle";
import { ScrollArea } from "./ui/scroll-area";
import {
  Banner,
  BannerAction,
  BannerActions,
  BannerDescription,
  BannerTitle,
} from "./ui/banner";
import { Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";
import { useEffect, useState, useRef, useMemo } from "react";
import { filePatches } from "@/lib/file-diff";
import { FileChange, FilePatchDiff } from "./FileDiff";
import {
  RefreshCw,
  FileCode2,
  FilePlus,
  Layers,
  ExternalLink,
  Columns2,
  Rows3,
} from "@/lib/icons";
import { call } from "../lib/api";
import { useStore } from "../lib/store";
type ReviewData = { diff: string; files: string[]; status: string };

/** Two columns of code need this much room; narrower, Split is unavailable. */
const SPLIT_MIN_WIDTH = "35rem";

/** File name first, so a long directory truncates and the name stays readable. */
function FileLabel({ path }: { path: string }) {
  const cut = path.lastIndexOf("/");
  return (
    <span className="review-file-label" title={path}>
      <span className="review-file-name">{path.slice(cut + 1)}</span>
      {cut > 0 && (
        <>
          {" "}
          <span className="review-file-dir">{path.slice(0, cut)}</span>
        </>
      )}
    </span>
  );
}

export function Review({ sessionId }: { sessionId: string }) {
  const { setError } = useStore();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Below this width the pane replaces the conversation, so focus follows it.
    const query = matchMedia("(max-width: 68.75rem)");
    const focusReview = () => {
      if (query.matches) panel.current?.focus({ preventScroll: true });
    };
    focusReview();
    query.addEventListener("change", focusReview);
    return () => query.removeEventListener("change", focusReview);
  }, []);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const node = panel.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next) setWidth(next);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const [data, setData] = useState<ReviewData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [file, setFile] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [split, setSplit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const patches = useMemo(() => filePatches(data?.diff ?? ""), [data?.diff]);
  const patchStats = useMemo(() => {
    const byFile = new Map<string, { added: number; removed: number }>();
    let added = 0;
    let removed = 0;
    for (const patch of patches) {
      let fileAdded = 0;
      let fileRemoved = 0;
      for (const hunk of patch.hunks) {
        for (const line of hunk.lines) {
          if (line.kind === "add") fileAdded += 1;
          else if (line.kind === "remove") fileRemoved += 1;
        }
      }
      byFile.set(patch.filename, { added: fileAdded, removed: fileRemoved });
      added += fileAdded;
      removed += fileRemoved;
    }
    return { byFile, added, removed };
  }, [patches]);
  const isUntracked = useMemo(() => {
    const entries = (data?.status ?? "").split(/[\0\n]/);
    const exact = new Set<string>();
    const dirs: string[] = [];
    for (const entry of entries) {
      if (!entry.startsWith("?? ")) continue;
      const path = entry.slice(3);
      if (path.endsWith("/")) dirs.push(path);
      else exact.add(path);
    }
    return (path: string) =>
      exact.has(path) || dirs.some((dir) => path.startsWith(dir));
  }, [data?.status]);
  const selectedPatch = patches.find((patch) => patch.filename === file);
  const selectedFile = useRef("");
  const request = useRef(0);
  const canSplit =
    width === null || width >= cssLengthToPixels(SPLIT_MIN_WIDTH);
  const sideBySide = split && canSplit;
  const refresh = async () => {
    // Only the latest request may write; an older one can resolve late.
    const id = ++request.current;
    setBusy(true);
    setAnnouncement("Refreshing changes");
    try {
      const next = await call<ReviewData>("get_review", { sessionId });
      if (request.current !== id) return;
      setData(next);
      setLoadError("");
      setAnnouncement("Changes updated");
      if (selectedFile.current && !next.files.includes(selectedFile.current)) {
        selectedFile.current = "";
        setFile("");
      }
    } catch (e) {
      if (request.current !== id) return;
      setLoadError(String(e));
      setAnnouncement("");
    } finally {
      if (request.current === id) setBusy(false);
    }
  };
  useEffect(() => {
    setData(null);
    setLoadError("");
    selectedFile.current = "";
    setFile("");
    void refresh();
  }, [sessionId]);
  const select = async (path: string) => {
    selectedFile.current = path;
    setFile(path);
    setText(null);
    setPreviewError("");
    if (patches.some((patch) => patch.filename === path)) return;
    try {
      const contents = await call<string>("read_file", { sessionId, path });
      if (selectedFile.current === path) setText(contents);
    } catch (e) {
      if (selectedFile.current === path) setPreviewError(String(e));
    }
  };
  const showAll = () => {
    selectedFile.current = "";
    setFile("");
  };
  const files = data?.files ?? [];
  return (
    <div ref={panel} className="review-body" tabIndex={-1} aria-busy={busy}>
      <div className="sidebar-panel-header review-toolbar">
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
        <div className="sidebar-panel-title">
          {files.length > 0 ? (
            <>
              <span>
                {files.length} {files.length === 1 ? "file" : "files"}
              </span>
              {(patchStats.added > 0 || patchStats.removed > 0) && (
                <span className="review-total-stats" aria-hidden="true">
                  {patchStats.added > 0 && (
                    <span className="review-stat-add">+{patchStats.added}</span>
                  )}
                  {patchStats.removed > 0 && (
                    <span className="review-stat-remove">-{patchStats.removed}</span>
                  )}
                </span>
              )}
            </>
          ) : (
            <span className="sidebar-panel-muted">Working tree</span>
          )}
        </div>
        <div className="review-toolbar-controls">
          <Tooltip content="Refresh changes" side="left">
            <Button
              size="icon-compact"
              variant="ghost"
              aria-label="Refresh changes"
              className="icon-button"
              onClick={() => {
                if (!busy) void refresh();
              }}
            >
              {busy ? (
                <ThinkingIndicatorGlyph size={rem(14)} />
              ) : (
                <RefreshCw size={rem(14)} />
              )}
            </Button>
          </Tooltip>
          {patches.length > 0 && (
            <TabsSubtle
              size="compact"
              selectedIndex={sideBySide ? 1 : 0}
              onSelect={(index) => {
                if (index === 1 && !canSplit) return;
                showAll();
                setSplit(index === 1);
              }}
              aria-label="Diff layout"
            >
              <TabsSubtleItem index={0} label="Unified" icon={Rows3} />
              {/* Stays focusable when unavailable so the reason can be read. */}
              <TabsSubtleItem
                index={1}
                label="Split"
                icon={Columns2}
                aria-disabled={!canSplit || undefined}
                title={
                  canSplit
                    ? undefined
                    : "Widen the sidebar to compare side by side"
                }
                className={canSplit ? undefined : "cursor-default opacity-50"}
              />
            </TabsSubtle>
          )}
        </div>
      </div>
      {loadError && (
        <Banner status="error" size="compact" className="review-alert">
          <BannerTitle>
            {data ? "Could not refresh changes" : "Could not load changes"}
          </BannerTitle>
          <BannerDescription>
            {loadError}
            {data && (
              <>
                <br />
                Showing the last loaded changes.
              </>
            )}
          </BannerDescription>
          <BannerActions>
            <BannerAction disabled={busy} onClick={() => void refresh()}>
              Try again
            </BannerAction>
          </BannerActions>
        </Banner>
      )}
      {files.length > 0 && (
        <ScrollArea className="review-file-scroll">
          <ActionList
            className="review-file-list"
            items={[
              {
                id: "all",
                content: (
                  <>
                    <Layers size={rem(14)} aria-hidden="true" />
                    <span className="review-all-label">All changes</span>
                    <span className="review-file-count">{files.length}</span>
                  </>
                ),
                selected: !file,
                onClick: showAll,
              },
              ...files.map((path) => {
                const stats = patchStats.byFile.get(path);
                const isNew = isUntracked(path);
                return {
                  id: path,
                  content: (
                    <>
                      {isNew ? (
                        <FilePlus size={rem(14)} className="review-file-icon-new" aria-hidden="true" />
                      ) : (
                        <FileCode2 size={rem(14)} aria-hidden="true" />
                      )}
                      <FileLabel path={path} />
                      {stats && (stats.added > 0 || stats.removed > 0) ? (
                        <span className="review-file-stats" aria-hidden="true">
                          {stats.added > 0 && (
                            <span className="review-stat-add">+{stats.added}</span>
                          )}
                          {stats.removed > 0 && (
                            <span className="review-stat-remove">-{stats.removed}</span>
                          )}
                        </span>
                      ) : isNew ? (
                        <span className="review-file-stats" aria-hidden="true">
                          <span className="review-file-new-tag">New</span>
                        </span>
                      ) : null}
                    </>
                  ),
                  selected: file === path,
                  onClick: () => void select(path),
                  // Every row carries the control so selecting a row does not
                  // remount its button and drop keyboard focus.
                  trailing: (
                    <Tooltip content="Open in external editor" side="left">
                      <Button
                        size="icon-compact"
                        variant="ghost"
                        aria-label={`Open ${path} in external editor`}
                        className="icon-button review-file-open"
                        tabIndex={file === path ? 0 : -1}
                        onClick={() =>
                          void call("open_in_editor", { sessionId, path }).catch(
                            (e) => setError(String(e)),
                          )
                        }
                      >
                        <ExternalLink size={rem(14)} />
                      </Button>
                    </Tooltip>
                  ),
                };
              }),
            ]}
          />
        </ScrollArea>
      )}
      {file ? (
        <div className="file-preview">
          {selectedPatch ? (
            <FilePatchDiff patch={selectedPatch} split={sideBySide} expanded />
          ) : previewError ? (
            <p className="file-change-note" role="status">
              {previewError}
            </p>
          ) : text !== null ? (
            <FileChange
              filename={file}
              before={
                data?.status.split(/[\0\n]/).includes(`?? ${file}`)
                  ? null
                  : undefined
              }
              after={text}
              expanded
            />
          ) : (
            <ThinkingIndicator
              className="file-change-note"
              label="Loading file…"
            />
          )}
        </div>
      ) : data?.diff ? (
        <div className="diff-view">
          {patches.length ? (
            patches.map((patch) => (
              <FilePatchDiff
                key={patch.filename}
                patch={patch}
                split={sideBySide}
                expanded
              />
            ))
          ) : (
            <pre className="review-diff-source" dir="ltr" tabIndex={0}>
              {data.diff}
            </pre>
          )}
        </div>
      ) : data ? (
        <div className="empty-panel">
          <span className="empty-panel-icon" aria-hidden="true">
            {files.length ? <FilePlus size={rem(16)} /> : <FileCode2 size={rem(16)} />}
          </span>
          <h3>
            {files.length
              ? "New files in this worktree"
              : "A clean starting point"}
          </h3>
          <p>
            {files.length
              ? "Select a file to preview its contents."
              : "File changes will appear here as your agent works."}
          </p>
        </div>
      ) : loadError ? null : (
        <ThinkingIndicator
          className="file-change-note"
          label="Loading changes…"
        />
      )}
    </div>
  );
}
