import { useEffect, useMemo, useRef, useState } from "react";
import { call } from "../lib/api";
import { rem } from "@/lib/units";
import {
  ArrowLeft,
  BookOpen,
  ChevronDown,
  CircleAlert,
  ExternalLink,
  FileText,
  Lightbulb,
  ListCheck,
  RefreshCw,
  Search,
  SlidersHorizontal,
  X,
} from "@/lib/icons";
import type { IconComponent } from "../lib/icon-context";
import { RichText } from "./shared";
import { ActionList } from "./fluid";
import { Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";
import { ScrollArea } from "./ui/scroll-area";
import {
  Banner,
  BannerAction,
  BannerActions,
  BannerDescription,
  BannerTitle,
} from "./ui/banner";
import {
  ThinkingIndicator,
  ThinkingIndicatorGlyph,
} from "./ui/thinking-indicator";
import "./project-context.css";

type DocMeta = {
  path: string;
  title: string;
  subtitle: string;
  icon: IconComponent;
  group: "knowledge" | "instructions";
  order: number;
};

const KNOWN_DOCS: Record<
  string,
  {
    title: string;
    icon: IconComponent;
    group: "knowledge" | "instructions";
    order: number;
  }
> = {
  "index.md": {
    title: "Overview",
    icon: BookOpen,
    group: "knowledge",
    order: 0,
  },
  "current-state.md": {
    title: "Current state",
    icon: ListCheck,
    group: "knowledge",
    order: 1,
  },
  "decisions.md": {
    title: "Decisions",
    icon: Lightbulb,
    group: "knowledge",
    order: 2,
  },
  "orchestrator.md": {
    title: "Orchestrator",
    icon: SlidersHorizontal,
    group: "instructions",
    order: 100,
  },
  "worker.md": {
    title: "Worker",
    icon: SlidersHorizontal,
    group: "instructions",
    order: 101,
  },
};

function describeDocument(path: string): DocMeta {
  const known = KNOWN_DOCS[path];
  if (known) {
    return {
      path,
      title: known.title,
      subtitle: path,
      icon: known.icon,
      group: known.group,
      order: known.order,
    };
  }
  const cut = path.lastIndexOf("/");
  const name = cut >= 0 ? path.slice(cut + 1) : path;
  const dir = cut > 0 ? path.slice(0, cut) : "";
  return {
    path,
    title: name,
    subtitle: dir,
    icon: FileText,
    group: "knowledge",
    order: 50,
  };
}

function sortDocuments(paths: string[]): DocMeta[] {
  return paths
    .map(describeDocument)
    .sort((a, b) => a.order - b.order || a.path.localeCompare(b.path));
}

export function ProjectContext({
  projectId,
  projectName,
  sessionId,
}: {
  projectId: string;
  projectName?: string;
  sessionId?: string;
}) {
  const [files, setFiles] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [text, setText] = useState<string | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [filesOpen, setFilesOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [announcement, setAnnouncement] = useState("");

  const listRequest = useRef(0);
  const docRequest = useRef(0);
  const selectedRef = useRef("");
  const readerRef = useRef<HTMLDivElement>(null);

  const documents = useMemo(() => sortDocuments(files), [files]);
  const filteredDocuments = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return documents;
    return documents.filter(
      (doc) =>
        doc.title.toLowerCase().includes(q) ||
        doc.path.toLowerCase().includes(q),
    );
  }, [documents, query]);

  const activeDoc = useMemo(
    () => (selected ? describeDocument(selected) : null),
    [selected],
  );

  const readDocument = async (path: string) => {
    const id = ++docRequest.current;
    setDocLoading(true);
    setNotice("");
    try {
      const content = await call<string>("read_project_document", {
        projectId,
        sessionId,
        path,
      });
      if (docRequest.current !== id) return;
      setText(content);
    } catch (e) {
      if (docRequest.current !== id) return;
      setNotice(String(e));
    } finally {
      if (docRequest.current === id) setDocLoading(false);
    }
  };

  const refresh = async (silent = false) => {
    const id = ++listRequest.current;
    setBusy(true);
    if (!silent) setAnnouncement("Refreshing project context");
    try {
      const nextFiles = await call<string[]>("project_documents", {
        projectId,
        sessionId,
      });
      if (listRequest.current !== id) return;
      const ordered = sortDocuments(nextFiles);
      setFiles(nextFiles);
      setLoaded(true);
      setLoadError("");
      setNotice("");
      const current = selectedRef.current;
      const nextSelected =
        current && nextFiles.includes(current)
          ? current
          : (ordered[0]?.path ?? "");
      selectedRef.current = nextSelected;
      setSelected(nextSelected);
      if (!silent) setAnnouncement("Project context updated");
      if (nextSelected) {
        await readDocument(nextSelected);
      } else {
        setText(null);
        setDocLoading(false);
      }
    } catch (e) {
      if (listRequest.current !== id) return;
      setLoaded(true);
      setLoadError(String(e));
      if (!silent) setAnnouncement("");
    } finally {
      if (listRequest.current === id) setBusy(false);
    }
  };

  useEffect(() => {
    setFiles([]);
    setLoaded(false);
    setSelected("");
    selectedRef.current = "";
    setHistory([]);
    setText(null);
    setLoadError("");
    setNotice("");
    setQuery("");
    void refresh(true);
  }, [projectId, sessionId]);

  const selectDocument = (path: string, recordHistory = false) => {
    if (recordHistory && selectedRef.current && selectedRef.current !== path) {
      const prev = selectedRef.current;
      setHistory((stack) => [...stack, prev]);
    } else if (!recordHistory) {
      setHistory([]);
    }
    selectedRef.current = path;
    setSelected(path);
    setText(null);
    if (readerRef.current) readerRef.current.scrollTop = 0;
    void readDocument(path);
  };

  const goBack = () => {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory((stack) => stack.slice(0, -1));
    if (files.includes(previous)) {
      selectedRef.current = previous;
      setSelected(previous);
      setText(null);
      if (readerRef.current) readerRef.current.scrollTop = 0;
      void readDocument(previous);
    }
  };

  const openInEditor = (path: string) => {
    void call("open_project_document", {
      projectId,
      sessionId,
      path,
    }).catch((e) => setNotice(String(e)));
  };

  const initialize = async () => {
    setBusy(true);
    setAnnouncement("Initializing project context");
    try {
      await call("initialize_project_context", { projectId });
      await refresh(true);
      setAnnouncement("Project context initialized");
    } catch (e) {
      setLoadError(String(e));
      setAnnouncement("");
    } finally {
      setBusy(false);
    }
  };

  const hasDocuments = files.length > 0;
  const previousDoc = history.length
    ? describeDocument(history[history.length - 1])
    : null;

  return (
    <div
      className="sidebar-section project-context"
      aria-busy={busy || docLoading}
    >
      <div className="sidebar-panel-header project-context-toolbar">
        <span className="sr-only" aria-live="polite">
          {announcement}
        </span>
        <div className="sidebar-panel-title">
          {hasDocuments ? (
            <>
              <span>
                {files.length} {files.length === 1 ? "document" : "documents"}
              </span>
              {projectName && (
                <span className="project-context-project-name" title={projectName}>
                  {projectName}
                </span>
              )}
            </>
          ) : (
            <span className="sidebar-panel-muted">
              {projectName || "Project context"}
            </span>
          )}
        </div>
        <div className="project-context-toolbar-controls">
          {hasDocuments && files.length > 1 && (
            <Tooltip
              content={filesOpen ? "Hide document list" : "Show document list"}
              side="left"
            >
              <Button
                size="icon-compact"
                variant="ghost"
                className="icon-button project-context-list-toggle"
                aria-label={
                  filesOpen ? "Hide document list" : "Show document list"
                }
                aria-expanded={filesOpen}
                data-open={filesOpen || undefined}
                onClick={() => setFilesOpen((open) => !open)}
              >
                <ChevronDown size={rem(14)} />
              </Button>
            </Tooltip>
          )}
          <Tooltip content="Refresh context" side="left">
            <Button
              size="icon-compact"
              variant="ghost"
              className="icon-button"
              aria-label="Refresh project context"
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
        </div>
      </div>

      {loadError && hasDocuments && (
        <Banner status="error" size="compact" className="project-context-alert">
          <BannerTitle>Could not refresh context</BannerTitle>
          <BannerDescription>{loadError}</BannerDescription>
          <BannerActions>
            <BannerAction disabled={busy} onClick={() => void initialize()}>
              Initialize or retry context
            </BannerAction>
          </BannerActions>
        </Banner>
      )}

      {notice && (
        <Banner status="error" size="compact" className="project-context-alert">
          <BannerTitle>Could not open document</BannerTitle>
          <BannerDescription>{notice}</BannerDescription>
          <BannerActions>
            <BannerAction onClick={() => setNotice("")}>Dismiss</BannerAction>
          </BannerActions>
        </Banner>
      )}

      {!loaded ? (
        <div className="project-context-loading">
          <ThinkingIndicator label="Loading context…" />
        </div>
      ) : loadError && !hasDocuments ? (
        <div className="empty-panel" data-tone="error" role="alert">
          <span className="empty-panel-icon" aria-hidden="true">
            <CircleAlert size={rem(16)} />
          </span>
          <h3>Context unavailable</h3>
          <p className="sidebar-error-detail">{loadError}</p>
          <Button
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() => void initialize()}
          >
            Initialize or retry context
          </Button>
        </div>
      ) : !hasDocuments ? (
        <div className="empty-panel">
          <span className="empty-panel-icon" aria-hidden="true">
            <BookOpen size={rem(16)} />
          </span>
          <h3>No context documents yet</h3>
          <p>
            Initialize this project&apos;s library to add an overview, decisions
            log, and current state notes.
          </p>
          <Button
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() => void initialize()}
          >
            Initialize context
          </Button>
        </div>
      ) : (
        <>
          {filesOpen && (
            <nav
              className="project-context-nav"
              aria-label="Context documents"
            >
              {files.length > 6 && (
                <div className="project-context-search">
                  <Search
                    size={rem(13)}
                    className="project-context-search-icon"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Filter documents…"
                    aria-label="Filter context documents"
                  />
                  {query && (
                    <Button
                      size="icon-compact"
                      variant="ghost"
                      className="icon-button project-context-search-clear"
                      aria-label="Clear filter"
                      onClick={() => setQuery("")}
                    >
                      <X size={rem(12)} />
                    </Button>
                  )}
                </div>
              )}
              <ScrollArea className="project-context-file-scroll">
                {filteredDocuments.length > 0 ? (
                  <ActionList
                    className="project-context-file-list"
                    items={filteredDocuments.map((doc) => {
                      const Icon = doc.icon;
                      const isSelected = selected === doc.path;
                      return {
                        id: doc.path,
                        selected: isSelected,
                        onClick: () => selectDocument(doc.path),
                        content: (
                          <>
                            <Icon
                              size={rem(14)}
                              className={
                                doc.group === "instructions"
                                  ? "project-context-icon-role"
                                  : undefined
                              }
                              aria-hidden="true"
                            />
                            <span
                              className="project-context-file-label"
                              title={doc.path}
                            >
                              <span className="project-context-file-title">
                                {doc.title}
                              </span>
                              {doc.subtitle && (
                                <span className="project-context-file-path">
                                  {doc.subtitle}
                                </span>
                              )}
                            </span>
                          </>
                        ),
                        trailing: (
                          <Tooltip content="Open in external editor" side="left">
                            <Button
                              size="icon-compact"
                              variant="ghost"
                              aria-label={`Open ${doc.path} in external editor`}
                              className="icon-button project-context-file-open"
                              tabIndex={isSelected ? 0 : -1}
                              onClick={() => openInEditor(doc.path)}
                            >
                              <ExternalLink size={rem(13)} />
                            </Button>
                          </Tooltip>
                        ),
                      };
                    })}
                  />
                ) : (
                  <p className="project-context-no-matches">
                    No documents matching &ldquo;{query.trim()}&rdquo;.
                  </p>
                )}
              </ScrollArea>
            </nav>
          )}

          {activeDoc && (
            <div className="project-context-reader">
              <div className="project-context-doc-bar">
                <div className="project-context-doc-identity">
                  {previousDoc && (
                    <Tooltip
                      content={`Back to ${previousDoc.title}`}
                      side="bottom"
                    >
                      <Button
                        size="icon-compact"
                        variant="ghost"
                        className="icon-button project-context-back"
                        aria-label={`Back to ${previousDoc.title}`}
                        onClick={goBack}
                      >
                        <ArrowLeft size={rem(13)} />
                      </Button>
                    </Tooltip>
                  )}
                  {(!filesOpen || previousDoc) && (
                    <span
                      className="project-context-doc-title"
                      title={activeDoc.path}
                    >
                      {activeDoc.title}
                    </span>
                  )}
                  <span
                    className="project-context-doc-path"
                    title={activeDoc.path}
                  >
                    {activeDoc.path}
                  </span>
                </div>
                <Tooltip content="Open in external editor" side="left">
                  <Button
                    size="compact"
                    variant="ghost"
                    className="project-context-open-button"
                    aria-label="Open context document in editor"
                    onClick={() => openInEditor(activeDoc.path)}
                  >
                    <ExternalLink size={rem(13)} />
                    <span>Open</span>
                  </Button>
                </Tooltip>
              </div>
              <div
                ref={readerRef}
                className="project-context-doc-body"
                onClickCapture={(event) => {
                  const link = (event.target as Element).closest<HTMLAnchorElement>(
                    "a[href]",
                  );
                  const href = link?.getAttribute("href");
                  if (
                    !href ||
                    /^[a-z][a-z0-9+.-]*:/i.test(href) ||
                    href.startsWith("#")
                  )
                    return;
                  event.preventDefault();
                  event.stopPropagation();
                  try {
                    const target = new URL(
                      href,
                      `https://harbor.invalid/${selected}`,
                    );
                    const path = decodeURIComponent(target.pathname.slice(1));
                    if (
                      target.origin !== "https://harbor.invalid" ||
                      !files.includes(path)
                    )
                      throw new Error(
                        "This link does not reference a document in this project.",
                      );
                    setNotice("");
                    selectDocument(path, true);
                  } catch (e) {
                    setNotice(String(e));
                  }
                }}
              >
                {docLoading && text === null ? (
                  <div className="project-context-loading">
                    <ThinkingIndicator label="Loading document…" />
                  </div>
                ) : text !== null && text.trim() ? (
                  <div className="project-context-prose">
                    <RichText text={text} />
                  </div>
                ) : text !== null ? (
                  <div className="empty-panel project-context-doc-empty">
                    <span className="empty-panel-icon" aria-hidden="true">
                      <FileText size={rem(16)} />
                    </span>
                    <h3>Empty document</h3>
                    <p>Open {activeDoc.path} in your editor to start writing.</p>
                    <Button
                      variant="secondary"
                      size="compact"
                      onClick={() => openInEditor(activeDoc.path)}
                    >
                      Open in editor
                    </Button>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
