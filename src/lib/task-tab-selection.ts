const key = (session: string) => `harbor.task-tab-selection.${session}`;

export function readTaskTabSelection(session: string): string {
  try {
    return localStorage.getItem(key(session)) || "parent";
  } catch {
    return "parent";
  }
}

export function saveTaskTabSelection(session: string, tab: string) {
  try {
    localStorage.setItem(key(session), tab);
  } catch {}
}

const nativeDismissedKey = (session: string) => `harbor.native-terminal-dismissed.${session}`;
export function readNativeTerminalDismissed(session: string): boolean {
  try { return localStorage.getItem(nativeDismissedKey(session)) === "true"; }
  catch { return false; }
}
export function saveNativeTerminalDismissed(session: string, dismissed: boolean) {
  try { localStorage.setItem(nativeDismissedKey(session), String(dismissed)); }
  catch { /* The current tab still closes when storage is unavailable. */ }
}

const workerTabsKey = (session: string) => `harbor.worker-tabs.${session}`;
export function readWorkerTabs(session: string): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(workerTabsKey(session)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}
export function saveWorkerTabs(session: string, ids: string[]) {
  try { localStorage.setItem(workerTabsKey(session), JSON.stringify(ids)); }
  catch { /* Open tabs still work for this window when storage is unavailable. */ }
}

const sidebarTabsKey = (session: string) => `harbor.sidebar-tabs.${session}`;
export function readSidebarTabs(session: string): string[] | null {
  try {
    const raw = localStorage.getItem(sidebarTabsKey(session));
    if (raw === null) return null;
    const saved = JSON.parse(raw);
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return null;
  }
}
export function saveSidebarTabs(session: string, sections: string[]) {
  try { localStorage.setItem(sidebarTabsKey(session), JSON.stringify(sections)); }
  catch { /* Open tabs still work for this window when storage is unavailable. */ }
}
