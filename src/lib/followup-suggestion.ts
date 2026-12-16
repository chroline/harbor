import { useEffect, useMemo, useState } from "react";
import { call, desktop } from "./api";
import type { FollowupMessage } from "./bindings/FollowupMessage";
import type { SupportedProviderId } from "./bindings/SupportedProviderId";
import type { TimelineEntry } from "./protocol";

export type FollowupSuggestion = { key: string; text: string };

export function useFollowupSuggestion(
  sessionId: string,
  scope: string | null,
  entries: TimelineEntry[],
  providerId: SupportedProviderId | null,
) {
  const { transcript, lastMessageId } = useMemo(() => {
    if (!desktop || !scope) return {};
    const recent = entries
      .flatMap((entry) => {
        if (entry.type !== "message") return [];
        const { id, role, text } = entry.message;
        return (role === "user" || role === "assistant") && text.trim()
          ? [{ id, role, text }]
          : [];
      })
      .slice(-12);
    const last = recent.at(-1);
    if (
      last?.role !== "assistant" ||
      !recent.some(({ role }) => role === "user")
    )
      return {};
    return {
      lastMessageId: last.id,
      transcript: JSON.stringify(
        recent.map(({ role, text }) => {
          if (text.length <= 4000) return { role, text };
          const characters = Array.from(text);
          if (characters.length <= 4000) return { role, text };
          return {
            role,
            text: `${characters.slice(0, 2000).join("")}\n…\n${characters.slice(-2000).join("")}`,
          };
        }),
      ),
    };
  }, [scope, entries]);
  const key = transcript
    ? `${scope}:${providerId}:${lastMessageId}:${transcript}`
    : "";
  const [result, setResult] = useState<{ key: string; text: string | null }>();
  const resolved = result?.key === key;

  useEffect(() => {
    if (!providerId || !transcript || resolved) return;
    let current = true;
    // Let turn completion and the message queue settle before starting the agent.
    const timer = window.setTimeout(async () => {
      const text = await call<string | null>("suggest_followup", {
        sessionId,
        providerId,
        transcript: JSON.parse(transcript) as FollowupMessage[],
      }).catch(() => null);
      if (current) setResult({ key, text });
    }, 350);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [key, providerId, resolved, sessionId, transcript]);

  return resolved && result.text ? { key, text: result.text } : undefined;
}
