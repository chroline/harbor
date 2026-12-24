import { ThinkingIndicatorGlyph } from "./ui/thinking-indicator";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { remarkCommandReferences } from "../lib/command-markdown";
import type { CommandRange } from "../lib/commands";
import { rem } from "@/lib/units";
import { Picker } from "./fluid";
import { Switch } from "./ui/switch";
import { Badge } from "./ui/badge";
import type { IconComponent } from "../lib/icon-context";
import {
  Children,
  createContext,
  createElement,
  memo,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type ReactElement,
} from "react";
import { StreamingText } from "./ui/streaming-text";
import { Terminal, Copy, Check, ChevronDown } from "@/lib/icons";
import Markdown, { defaultUrlTransform, type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { MermaidBlock } from "./MermaidBlock";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./ui/table";
import { MessageImage, MessageImageContext, fileUrlToPath, localFilePath } from "./MessageImage";
import type { RootContent } from "hast";
import { Button } from "./ui/button";
import { Tooltip } from "./ui/tooltip";
import { call } from "../lib/api";
import {
  options,
  values,
  record,
  array,
  str,
  statusLabel,
} from "../lib/protocol";
import { useStore } from "../lib/store";
import type { SessionRecord } from "../lib/bindings/SessionRecord";
import { findAdapter } from "../adapters";

export function Mark({ size = 25 }: { size?: number | string }) {
  return (
    <svg
      width={rem(size)}
      height={rem(size)}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M5 20V11l5-3v9l6 3.5 6-3.5V8l5 3v9l-11 6.5L5 20Z"
        fill="currentColor"
      />
      <path
        d="m10 5 6-3.5L22 5l-6 3.5L10 5Z"
        fill="currentColor"
        opacity=".55"
      />
    </svg>
  );
}
export function ProviderIcon({
  id,
  size = 18,
}: {
  id: string;
  size?: number | string;
}) {
  const icon = findAdapter(id)?.icon;
  return (
    <span className={`provider-icon ${id}`} aria-hidden="true">
      {icon ? (
        <span
          className="provider-brand-mark"
          style={{
            width: rem(size),
            height: rem(size),
            maskImage: `url("${icon}")`,
            WebkitMaskImage: `url("${icon}")`,
          }}
        />
      ) : (
        <Terminal size={rem(size)} />
      )}
    </span>
  );
}
export const SpinnerIcon: IconComponent = ({ className, ...props }) => (
  <ThinkingIndicatorGlyph {...props} className={className} />
);

const glyphs = new Map<string, IconComponent>();
export function providerGlyph(id: string): IconComponent {
  if (!glyphs.has(id))
    glyphs.set(id, ({ size = 16 }) => <ProviderIcon id={id} size={size} />);
  return glyphs.get(id)!;
}
export function Tip({ text, children }: { text: string; children: ReactNode }) {
  return <Tooltip content={text}>{children as ReactElement}</Tooltip>;
}
export function IconButton({
  label,
  children,
  onClick,
  disabled = false,
  className = "",
  size = "icon",
}: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  size?: "icon" | "icon-compact";
}) {
  return (
    <Tip text={label}>
      <Button
        size={size}
        variant="ghost"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        className={`icon-button ${className}`}
      >
        {children}
      </Button>
    </Tip>
  );
}
export function Status({ status }: { status: string }) {
  return (
    <Badge className={`status status-${status}`}>
      <i />
      {statusLabel(status)}
    </Badge>
  );
}
export function CopyButton({ text }: { text: string | (() => string) }) {
  const [copied, setCopied] = useState(false);
  const { setError } = useStore();
  return (
    <IconButton
      label={copied ? "Copied" : "Copy"}
      onClick={() => {
        navigator.clipboard
          .writeText(typeof text === "function" ? text() : text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          })
          .catch((e) => setError(`Could not copy: ${String(e)}`));
      }}
    >
      {copied ? <Check size={rem(14)} /> : <Copy size={rem(14)} />}
    </IconButton>
  );
}
// Keep Markdown renderers stable across composer updates and streamed tokens.
type MarkdownStream = "existing" | "new";
const MarkdownStreaming = createContext<MarkdownStream | undefined>(undefined);

function markdownText(node: RootContent): string {
  return node.type === "text"
    ? node.value
    : "children" in node
      ? node.children.map(markdownText).join("")
      : "";
}

function streamLeaves(children: ReactNode, streaming?: MarkdownStream) {
  if (!streaming) return children;
  return Children.map(children, (child) =>
    typeof child === "string" && /\S/.test(child) ? (
      <StreamingText wordMs={0} animateOnMount={streaming === "new"}>
        {child}
      </StreamingText>
    ) : (
      child
    ),
  );
}

function streamed(
  tag:
    | "p"
    | "li"
    | "em"
    | "strong"
    | "del"
    | "blockquote"
    | "h1"
    | "h2"
    | "h3"
    | "h4"
    | "h5"
    | "h6",
) {
  return function StreamedMarkdown({
    node: _node,
    children,
    ...props
  }: ComponentProps<typeof tag> & { node?: unknown }) {
    const streaming = useContext(MarkdownStreaming);
    return createElement(tag, props, streamLeaves(children, streaming));
  };
}

function markdownUrlTransform(url: string): string {
  if (
    fileUrlToPath(url) ||
    /^[^/:?#]+\.[a-z0-9]+:\d+(?:[:-]\d+)?$/i.test(url)
  )
    return url;
  return defaultUrlTransform(url);
}

export function ChatLink({ href, children }: { href?: string; children: ReactNode }) {
  const { setError } = useStore();
  const imageContext = useContext(MessageImageContext);
  const localPath = href ? localFilePath(href) : undefined;
  const link = (
    <a href={href} target="_blank" rel="noreferrer" onClick={(event) => {
      if (href && (localPath || /^file:/i.test(href))) {
        event.preventDefault();
        if (!imageContext || !localPath) return;
        void call("open_message_file", {
          ...imageContext,
          source: localPath,
        }).catch((error) => setError(`Could not open path: ${String(error)}`));
        return;
      }
      if (isTauri() && href && /^(https?:|mailto:)/i.test(href)) {
        event.preventDefault();
        void openUrl(href).catch((error) => setError(`Could not open link: ${String(error)}`));
      }
    }}>
      {children}
    </a>
  );
  return href ? <Tooltip content={href} className="chat-link-preview">{link}</Tooltip> : link;
}

function MarkdownOrderedList({ node: _node, children, start, style, ...props }: ComponentProps<"ol"> & { node?: unknown }) {
  const ref = useRef<HTMLOListElement>(null);
  const itemCount = Children.count(children);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const measure = () => {
      const widths = Array.from(list.children, (child) =>
        child.tagName === "LI" ? parseFloat(getComputedStyle(child, "::before").width) || 0 : 0,
      );
      list.style.setProperty("--list-marker-width", `${widths.reduce((max, width) => Math.max(max, width), 0)}px`);
    };
    measure();
    void document.fonts?.ready.then(measure);
  }, [itemCount, start]);
  return <ol {...props} ref={ref} start={start} style={style}>{children}</ol>;
}

// Chat tables use the same primitives as the rest of the app. Cells wrap, since
// message prose is not a data grid, and still reveal word by word while streaming.
type MarkdownNode = { node?: unknown };
function MarkdownCell({ node: _node, children, ...props }: ComponentProps<"td"> & MarkdownNode) {
  const streaming = useContext(MarkdownStreaming);
  return (
    <TableCell {...props} className="h-auto min-w-24 py-2 whitespace-normal">
      {streamLeaves(children, streaming)}
    </TableCell>
  );
}
function MarkdownHeadCell({ node: _node, children, ...props }: ComponentProps<"th"> & MarkdownNode) {
  const streaming = useContext(MarkdownStreaming);
  return (
    <TableHead {...props} className="h-auto py-2 font-medium whitespace-normal">
      {streamLeaves(children, streaming)}
    </TableHead>
  );
}
const markdownComponents: Components = {
  table: ({ node: _node, ...props }) => <Table className="text-[length:inherit]" {...props} />,
  thead: ({ node: _node, ...props }) => <TableHeader {...props} />,
  tbody: ({ node: _node, ...props }) => <TableBody {...props} />,
  tr: ({ node: _node, ...props }) => <TableRow {...props} />,
  td: MarkdownCell,
  th: MarkdownHeadCell,
  img: ({ src, alt, title }) => <MessageImage src={typeof src === "string" ? src : undefined} alt={alt} title={title} />,
  ol: MarkdownOrderedList,
  a: ({ children, href }) => {
    const streaming = useContext(MarkdownStreaming);
    return <ChatLink href={href}>{streamLeaves(children, streaming)}</ChatLink>;
  },
  pre: ({ node, children, ...props }) => {
    const streaming = Boolean(useContext(MarkdownStreaming));
    const code = node?.children.find(
      (child) => child.type === "element" && child.tagName === "code",
    );
    if (code?.type === "element") {
      const classes = code.properties.className;
      const className = Array.isArray(classes)
        ? classes.join(" ")
        : String(classes ?? "");
      if (/(?:^|\s)language-mermaid(?:\s|$)/i.test(className)) {
        return (
          <MermaidBlock
            text={code.children.map(markdownText).join("").replace(/\n$/, "")}
            streaming={streaming}
          />
        );
      }
    }
    const codeText = code?.type === "element"
      ? code.children.map(markdownText).join("").replace(/\n$/, "")
      : "";
    return (
      <div className="markdown-code-block">
        <div className="markdown-code-actions"><CopyButton text={codeText} /></div>
        <pre {...props} dir="ltr" tabIndex={0}>
          {children}
        </pre>
      </div>
    );
  },
  p: streamed("p"),
  li: streamed("li"),
  em: streamed("em"),
  strong: streamed("strong"),
  del: streamed("del"),
  blockquote: streamed("blockquote"),
  h1: streamed("h1"),
  h2: streamed("h2"),
  h3: streamed("h3"),
  h4: streamed("h4"),
  h5: streamed("h5"),
  h6: streamed("h6"),
};

// Parsing the bounded transcript is expensive. Drafts and unrelated session
// updates must not parse every unchanged message on each keystroke.
export const RichText = memo(function RichText({
  text,
  commandRanges = [],
  streaming = false,
  animateFirstChunk = false,
}: {
  text: string;
  commandRanges?: CommandRange[];
  /** Reveal words that arrive while this reply is still streaming. */
  streaming?: boolean;
  animateFirstChunk?: boolean;
}) {
  const previousText = useRef(text);
  const newText = animateFirstChunk || text !== previousText.current;
  useLayoutEffect(() => {
    previousText.current = text;
  }, [text]);
  const stream = streaming ? (newText ? "new" : "existing") : undefined;
  return (
    <MarkdownStreaming.Provider value={stream}>
      <div className="markdown typeset">
        <Markdown
          remarkPlugins={[
            remarkGfm,
            [remarkCommandReferences, { ranges: commandRanges }],
          ]}
          urlTransform={markdownUrlTransform}
          components={markdownComponents}
        >
          {text}
        </Markdown>
      </div>
    </MarkdownStreaming.Provider>
  );
});
export function ConfigControls({ session }: { session: SessionRecord }) {
  const { updateSession, setError } = useStore();
  const [busy, setBusy] = useState(false);
  const opts = options(session.configOptions);
  const set = async (id: string, value: string | boolean) => {
    setBusy(true);
    try {
      updateSession(
        await call<SessionRecord>("set_config", {
          sessionId: session.id,
          configId: id,
          value,
        }),
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="config-controls">
      {opts.map((o) => (
        <div key={o.id} className="config-field">
          <span>{o.name}</span>
          {o.type === "boolean" ? (
            <Switch
              label={o.name}
              checked={o.currentValue === true}
              disabled={busy}
              onToggle={() => void set(o.id, o.currentValue !== true)}
            />
          ) : (
            <Picker
              label={o.name}
              value={String(o.currentValue)}
              disabled={busy}
              searchable={o.category === "model"}
              onValueChange={(v) => void set(o.id, v)}
              items={values(o).map((v) => ({ value: v.value, label: v.name }))}
            />
          )}
        </div>
      ))}
      {!opts.length && (
        <>
          {array(record(session.models).availableModels).length > 0 && (
            <div className="config-field">
              <span>Model</span>
              <Picker
                label="Model"
                searchable
                disabled={busy}
                value={str(record(session.models).currentModelId)}
                onValueChange={(v) => void set("__legacy_model", v)}
                items={array(record(session.models).availableModels).map(
                  (v) => ({
                    value: str(record(v).modelId),
                    label: str(record(v).name),
                  }),
                )}
              />
            </div>
          )}
          {array(record(session.modes).availableModes).length > 0 && (
            <div className="config-field">
              <span>Mode</span>
              <Picker
                label="Mode"
                disabled={busy}
                value={str(record(session.modes).currentModeId)}
                onValueChange={(v) => void set("__legacy_mode", v)}
                items={array(record(session.modes).availableModes).map((v) => ({
                  value: str(record(v).id),
                  label: str(record(v).name),
                }))}
              />
            </div>
          )}
          <p className="muted text-xs">
            {record(session.models).availableModels
              ? "This session returned no separate reasoning control."
              : "This session returned no model or reasoning controls. Check the executable version and provider sign-in."}
          </p>
        </>
      )}
      {busy && <ThinkingIndicatorGlyph size={rem(14)} />}
      {opts.length > 0 &&
        !opts.some(
          (o) => o.category === "thought_level" || o.id.includes("effort"),
        ) && (
          <p className="muted text-xs">
            This session returned no separate reasoning control. Some providers
            include effort in their model variants.
          </p>
        )}
    </div>
  );
}
