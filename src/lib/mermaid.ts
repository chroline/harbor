import { LruCache } from "./lru-cache";

// Mermaid's configuration is global. Serialize initialization and rendering so
// concurrent chat blocks cannot change another diagram's theme mid-render.
let queue: Promise<unknown> = Promise.resolve();
let nextId = 0;
const MAX_CACHE_ENTRIES = 64;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const cache = new LruCache<string, string>(
  MAX_CACHE_ENTRIES,
  MAX_CACHE_BYTES,
  (svgUrl) => svgUrl.length,
);
const cacheKey = (text: string, dark: boolean) =>
  `${dark ? "dark" : "light"}:${text}`;

export function cachedMermaid(text: string, dark: boolean): string | undefined {
  return cache.get(cacheKey(text, dark));
}

export function clearMermaidCache(): void {
  cache.clear();
}

export function renderMermaid(
  text: string,
  dark: boolean,
  cancelled: () => boolean,
): Promise<string | undefined> {
  const key = cacheKey(text, dark);
  const existing = cache.get(key);
  if (existing) return Promise.resolve(existing);
  const job = queue
    .catch(() => {})
    .then(async () => {
      if (cancelled()) return;
      const cached = cache.get(key);
      if (cached) return cached;
      const { default: mermaid } = await import("mermaid");
      if (cancelled()) return;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        suppressErrorRendering: true,
        theme: dark ? "dark" : "default",
        fontFamily: "Arial, sans-serif",
        htmlLabels: false,
      });
      // A dedicated offscreen container keeps Mermaid's measuring and any error
      // markup out of the conversation, and is always removed after rendering.
      const container = document.createElement("div");
      container.style.cssText =
        "position:fixed;left:-100000px;top:0;visibility:hidden";
      document.body.append(container);
      try {
        const { svg } = await mermaid.render(
          `harbor-mermaid-${++nextId}`,
          text,
          container,
        );
        const svgDocument = new DOMParser().parseFromString(
          svg,
          "image/svg+xml",
        );
        const root = svgDocument.documentElement;
        const bounds = root
          .getAttribute("viewBox")
          ?.trim()
          .split(/[\s,]+/)
          .map(Number);
        if (bounds?.length === 4 && bounds[2] > 0 && bounds[3] > 0) {
          // Give image consumers an intrinsic aspect ratio in WebKit as well
          // as Chromium; Mermaid otherwise emits width="100%" without height.
          root.setAttribute("width", String(bounds[2]));
          root.setAttribute("height", String(bounds[3]));
        }
        const image = new XMLSerializer().serializeToString(root);
        // An image isolates SVG styles, IDs and links from the app and lets the
        // inline preview and lightbox safely reuse the same render.
        const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(image)}`;
        cache.set(key, dataUrl);
        return dataUrl;
      } finally {
        container.remove();
      }
    });
  queue = job;
  return job;
}
