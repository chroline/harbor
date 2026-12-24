import { usePersistedSessionIds } from "./persisted-session-ids";

export const PINNED_CHATS_KEY = "harbor.pinned-chats.v1";

export function usePinnedChats(sessionIds?: ReadonlySet<string>) {
  const [pinnedChatIds, setPinnedChatIds] = usePersistedSessionIds(
    PINNED_CHATS_KEY,
    sessionIds,
  );

  const togglePinnedChat = (id: string) => {
    setPinnedChatIds((current) =>
      current.includes(id)
        ? current.filter((pinnedId) => pinnedId !== id)
        : [...current, id],
    );
  };

  return { pinnedChatIds, togglePinnedChat };
}
