import { expect, it } from "vitest";
import { LruCache } from "./lru-cache";

it("promotes entries on get and evicts least-recently-used entries by count", () => {
  const cache = new LruCache<string, string>(2);
  cache.set("a", "1");
  cache.set("b", "2");
  expect(cache.get("a")).toBe("1");
  cache.set("c", "3");
  expect(cache.get("b")).toBeUndefined();
  expect(cache.get("a")).toBe("1");
  expect(cache.get("c")).toBe("3");
});

it("enforces weight budgets and rejects oversized items without evicting valid entries", () => {
  const cache = new LruCache<string, string>(10, 10, (value) => value.length);
  cache.set("a", "12345");
  cache.set("b", "67890");
  expect(cache.get("a")).toBe("12345");
  cache.set("c", "abcd");
  expect(cache.get("b")).toBeUndefined();
  expect(cache.get("a")).toBe("12345");
  expect(cache.get("c")).toBe("abcd");

  cache.set("huge", "01234567890");
  expect(cache.get("huge")).toBeUndefined();
  expect(cache.get("a")).toBe("12345");
  expect(cache.get("c")).toBe("abcd");

  cache.delete("a");
  expect(cache.get("a")).toBeUndefined();
  cache.clear();
  expect(cache.get("c")).toBeUndefined();
});
