import { useSyncExternalStore } from "react";
import type { FeatureFlags } from "./bindings/FeatureFlags";

// Packaged development builds use the development mode even when optimized.
export const developmentFeaturesEnabled =
  import.meta.env.MODE === "development" || import.meta.env.MODE === "test";

export const defaultFeatureFlags: FeatureFlags = {
  chatSidebarEnabled: true,
  sidebarPullRequestIconsEnabled: developmentFeaturesEnabled,
  projectsEnabled: developmentFeaturesEnabled,
};

export type FeatureFlagKey = keyof FeatureFlags;

export const FEATURE_FLAG_DEFINITIONS: readonly {
  key: FeatureFlagKey;
  label: string;
  description: string;
}[] = [
  {
    key: "chatSidebarEnabled",
    label: "Chat sidebar",
    description:
      "Show the right-hand side panel inside chats for Changes, Pull request, Agents, and Processes.",
  },
  {
    key: "sidebarPullRequestIconsEnabled",
    label: "Sidebar pull request icons",
    description:
      "Show pull request status badges next to conversations in the left sidebar.",
  },
  {
    key: "projectsEnabled",
    label: "Projects",
    description:
      "Show the Projects section in the sidebar, project creation and editing, and project conversations and archives.",
  },
];

let currentFlags: FeatureFlags = { ...defaultFeatureFlags };
const listeners = new Set<() => void>();

export function equalFeatureFlags(a: FeatureFlags, b: FeatureFlags): boolean {
  return (
    a.chatSidebarEnabled === b.chatSidebarEnabled &&
    a.sidebarPullRequestIconsEnabled === b.sidebarPullRequestIconsEnabled &&
    a.projectsEnabled === b.projectsEnabled
  );
}

export function getFeatureFlags(): FeatureFlags {
  return currentFlags;
}

export function applyFeatureFlags(next: FeatureFlags): void {
  if (equalFeatureFlags(currentFlags, next)) return;
  currentFlags = { ...next };
  for (const listener of listeners) listener();
}

export function resetFeatureFlags(): void {
  applyFeatureFlags(defaultFeatureFlags);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFeatureFlags(): FeatureFlags {
  return useSyncExternalStore(subscribe, getFeatureFlags, getFeatureFlags);
}
