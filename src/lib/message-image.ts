import { call } from "./api";
import { LruCache } from "./lru-cache";

export type MessageImageScope = {
  sessionId: string;
  childId: string | null;
};

const MAX_IMAGE_ENTRIES = 64;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const cache = new LruCache<string, string>(
  MAX_IMAGE_ENTRIES,
  MAX_IMAGE_BYTES,
  (url) => url.length,
);

const cacheKey = (scope: MessageImageScope, source: string) =>
  JSON.stringify([scope.sessionId, scope.childId, source]);

export function cachedMessageImage(
  scope: MessageImageScope | null,
  source: string | undefined,
): string | undefined {
  if (!scope || !source) return undefined;
  return cache.get(cacheKey(scope, source));
}

export async function readMessageImage(
  scope: MessageImageScope,
  source: string,
): Promise<string> {
  const key = cacheKey(scope, source);
  const existing = cache.get(key);
  if (existing) return existing;
  const url = await call<string>("read_message_image", { ...scope, source });
  if (url) cache.set(key, url);
  return url;
}

export function invalidateMessageImage(
  scope: MessageImageScope | null,
  source: string | undefined,
): void {
  if (!scope || !source) return;
  cache.delete(cacheKey(scope, source));
}

export function clearMessageImageCache(): void {
  cache.clear();
}
