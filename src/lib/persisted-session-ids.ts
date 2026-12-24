import { useEffect, useState } from "react";

export const CLOSED_AGENT_TABS_KEY = "harbor.closed-agent-tabs.v1";

function readSessionIds(storageKey: string): string[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(storageKey) ?? "[]",
    );
    return Array.isArray(value)
      ? [...new Set(value.filter((id): id is string => typeof id === "string"))]
      : [];
  } catch {
    return [];
  }
}

export function usePersistedSessionIds(
  storageKey: string,
  sessionIds?: ReadonlySet<string>,
) {
  const [ids, setIds] = useState(() => readSessionIds(storageKey));

  useEffect(() => {
    if (!sessionIds) return;
    setIds((current) => {
      const valid = current.filter((id) => sessionIds.has(id));
      return valid.length === current.length ? current : valid;
    });
  }, [sessionIds]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(ids));
    } catch {
      /* Keep UI state usable when local storage is unavailable. */
    }
  }, [storageKey, ids]);

  return [ids, setIds] as const;
}
