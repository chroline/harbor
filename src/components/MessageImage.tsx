import { ThinkingIndicatorGlyph } from "./ui/thinking-indicator";
import { createContext, useContext, useEffect, useState } from "react";
import { call } from "../lib/api";
import { LightboxPhoto } from "./ui/lightbox";

export const MessageImageContext = createContext<{
  sessionId: string;
  childId: string | null;
} | null>(null);

function decodePath(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Convert a local file: URI into a filesystem path (stripping query/hash). */
export function fileUrlToPath(href: string): string | undefined {
  if (!/^file:/i.test(href)) return undefined;
  try {
    const url = new URL(href);
    if (url.hostname && url.hostname.toLowerCase() !== "localhost")
      return undefined;
    const decoded = decodePath(url.pathname);
    return /^\/[a-z]:\//i.test(decoded) ? decoded.slice(1) : decoded;
  } catch {
    return undefined;
  }
}

const FILE_LINE_SUFFIX = /^[^/:?#]+\.[a-z0-9]+:\d+(?:[:-]\d+)?$/i;

/** Extract a local filesystem path from a file: URI or plain relative/absolute path. */
export function localFilePath(href: string): string | undefined {
  const fromUrl = fileUrlToPath(href);
  if (fromUrl) return fromUrl;
  if (!href || href.startsWith("#") || href.startsWith("//")) return undefined;
  if (
    /^[a-z][a-z\d+.-]*:/i.test(href) &&
    !FILE_LINE_SUFFIX.test(href)
  )
    return undefined;
  const withoutFragment = href.split(/[?#]/, 1)[0];
  return withoutFragment ? decodePath(withoutFragment) : undefined;
}

/** Markdown image paths belong to the conversation, not the UI's origin. */
export function MessageImage({
  src,
  alt,
  title,
}: {
  src?: string;
  alt?: string;
  title?: string;
}) {
  const context = useContext(MessageImageContext);
  const filePath = src ? fileUrlToPath(src) : undefined;
  const localPath = src ? localFilePath(src) : undefined;
  const local = !!localPath;
  const source = localPath ?? src;
  const key = `${context?.sessionId}:${context?.childId}:${source}`;
  const [dimensions, setDimensions] = useState({
    key: "",
    width: 1,
    height: 1,
  });
  const [loaded, setLoaded] = useState<{
    key: string;
    url?: string;
    failed?: boolean;
  } | null>(null);
  useEffect(() => {
    if (!local || !context || !source) return;
    let cancelled = false;
    void call<string>("read_message_image", { ...context, source })
      .then((url) => {
        if (!cancelled) setLoaded({ key, url });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [local, context, source, key]);
  const resolved =
    local && context
      ? loaded?.key === key
        ? loaded.url
        : undefined
      : filePath
        ? undefined
        : src;
  const failed = (loaded?.key === key && loaded.failed) || (!!filePath && !context);
  if (failed || !src)
    return (
      <span
        role="img"
        aria-label={alt || "Image unavailable"}
        title={src}
        className="inline-flex rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground"
      >
        {alt ? `${alt} — ` : ""}Image unavailable
      </span>
    );
  if (!resolved)
    return (
      <span role="status" className="inline-flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
        <ThinkingIndicatorGlyph />
        <span className="shimmer-text">Loading image…</span>
      </span>
    );
  return (
    <LightboxPhoto
      key={resolved}
      src={resolved}
      alt={alt || "Image"}
      width={dimensions.key === key ? dimensions.width : 1}
      height={dimensions.key === key ? dimensions.height : 1}
      className="max-w-full rounded-lg"
    >
      <img
        src={resolved}
        alt={alt ?? ""}
        title={title}
        className="max-h-[40rem] max-w-full rounded-lg object-contain"
        onLoad={(event) => {
          const { naturalWidth: width, naturalHeight: height } =
            event.currentTarget;
          if (width && height) setDimensions({ key, width, height });
        }}
        onError={() => setLoaded({ key, failed: true })}
      />
    </LightboxPhoto>
  );
}
