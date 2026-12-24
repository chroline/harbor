import { reconcileStorage } from "./reconcile-storage";
import { pruneDraftFiles } from "./attachments";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AutoReconnect } from "./auto-reconnect";
import { SessionConfiguration } from "./session-configuration";
import { invalidateProviderConfig } from "./provider-config";
import { listen } from "@tauri-apps/api/event";
import { call, desktop, browserBootstrap } from "./api";
import { emptyTranscript, reduceEvent, type Transcript } from "./protocol";
import {
  pruneTranscriptCache,
  readTranscriptCache,
  writeTranscriptCache,
} from "./transcript-cache";
import type { ActiveSubagent } from "./bindings/ActiveSubagent";
import type { Bootstrap } from "./bindings/Bootstrap";
import type { SessionRecord } from "./bindings/SessionRecord";
import type { SessionEvent } from "./bindings/SessionEvent";
import type { RecentEvents } from "./bindings/RecentEvents";
import type { PullRequestSnapshot } from "./bindings/PullRequestSnapshot";
import type { FeatureFlagsState } from "./bindings/FeatureFlagsState";
import { applyFeatureFlags } from "./feature-flags";
type Store = {
  data: Bootstrap;
  ready: boolean;
  refresh: () => Promise<void>;
  transcripts: Record<string, Transcript>;
  loadedTranscripts: ReadonlySet<string>;
  visibleTranscripts: ReadonlySet<string>;
  activeSubagents: NonNullable<Bootstrap["activeSubagents"]>;
  loadTranscript: (id: string) => Promise<void>;
  setActiveSession: (id: string | null) => void;
  error: string | null;
  setError: (error: string | null) => void;
  updateSession: (s: SessionRecord) => void;
  configuration: SessionConfiguration;
  /** In-memory pull requests, keyed by session. Not written onto SessionRecord. */
  pullRequests: Record<string, PullRequestSnapshot>;
  rememberPullRequest: (snapshot: PullRequestSnapshot) => void;
  updateFeatureFlags: (next: FeatureFlagsState) => void;
};
const Context = createContext<Store | null>(null);
export function StoreProvider({
  children,
  autoReconnect = true,
}: {
  children: ReactNode;
  autoReconnect?: boolean;
}) {
  const [ready, setReady] = useState(!desktop);
  const [data, setData] = useState<Bootstrap>(browserBootstrap);
  const [subagentActivity, setSubagentActivity] = useState<Record<string, ActiveSubagent[]>>({});
  // Live changes can arrive before a bootstrap response has finished.
  const activeSubagents = useMemo(
    () => ({ ...data.activeSubagents, ...subagentActivity }),
    [data.activeSubagents, subagentActivity],
  );
  const installationScan = useRef({ started: 0, applied: 0 });
  const previousInstalledProviders = useRef<string[] | undefined>(undefined);
  const [transcripts, setTranscripts] = useState<Record<string, Transcript>>(
    {},
  );
  const cached = useRef<Record<string, Transcript>>({});
  // Live events can create partial entries for unopened chats. Only histories
  // read from the beginning are safe checkpoints for incremental loading.
  const hydrated = useRef(new Set<string>());
  const visible = useRef(new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const [pullRequests, setPullRequests] = useState<Record<string, PullRequestSnapshot>>({});
  const rememberPullRequest = (snapshot: PullRequestSnapshot) => {
    setPullRequests((current) => ({ ...current, [snapshot.sessionId]: snapshot }));
  };
  const featureFlagsRevision = useRef(0);
  const updateFeatureFlags = (next: FeatureFlagsState) => {
    featureFlagsRevision.current += 1;
    applyFeatureFlags(next.flags);
    setData((current) => ({ ...current, featureFlags: next }));
  };
  const pending = useRef<SessionEvent[]>([]);
  const loading = useRef(new Set<string>());
  const live = useRef<Record<string, SessionEvent[]>>({});
  const active = useRef("");
  const [activeSessionId, setActiveSession] = useState<string | null>(null);
  const reconnect = useRef(new AutoReconnect());
  const [, configurationChanged] = useState(0);
  const configurationRef = useRef<SessionConfiguration | null>(null);
  const bound = (cache: Record<string, Transcript>) => {
    const keys = Object.keys(cache)
      .filter((k) => k !== active.current)
      .sort((a, b) => cache[b].lastSequence - cache[a].lastSequence)
      .slice(0, 5);
    if (cache[active.current]) keys.push(active.current);
    for (const id of hydrated.current)
      if (!keys.includes(id)) hydrated.current.delete(id);
    for (const id of visible.current)
      if (!keys.includes(id)) visible.current.delete(id);
    return Object.fromEntries(keys.map((k) => [k, cache[k]]));
  };
  const publishTranscripts = (cache: Record<string, Transcript>) => {
    cached.current = bound(cache);
    setTranscripts(cached.current);
  };
  const updateSession = (s: SessionRecord) => {
    configurationRef.current?.observe(s);
    setData((d) => ({
      ...d,
      sessions: d.sessions.some((x) => x.id === s.id)
        ? d.sessions.map((x) => (x.id === s.id ? s : x))
        : [...d.sessions, s],
    }));
  };
  if (!configurationRef.current)
    configurationRef.current = new SessionConfiguration({
      apply: (sessionId, configId, value) =>
        call<SessionRecord>("set_config", { sessionId, configId, value }),
      update: updateSession,
      changed: () => configurationChanged((v) => v + 1),
      hold: desktop ? (sessionId, blocked) => call<void>("hold_prompt_queue", {sessionId, blocked}) : undefined,
    });
  const configuration = configurationRef.current;
  const acceptInstallationScan = (request: number) => {
    // A refresh and a focus scan can finish in either order.
    if (request < installationScan.current.applied) return false;
    installationScan.current.applied = request;
    return true;
  };
  const refresh = async () => {
    if (desktop) {
      const request = ++installationScan.current.started;
      const flagsRevision = featureFlagsRevision.current;
      const next = await call<Bootstrap>("bootstrap");
      const featureFlagsAreCurrent =
        next.featureFlags !== undefined &&
        featureFlagsRevision.current === flagsRevision;
      if (featureFlagsAreCurrent && next.featureFlags) {
        applyFeatureFlags(next.featureFlags.flags);
      }
      const ids = new Set(next.sessions.map((s) => s.id));
      try { reconcileStorage(localStorage, ids); } catch { /* Storage may be unavailable. */ }
      pruneDraftFiles(ids);
      void pruneTranscriptCache(ids);
      const installScanIsCurrent =
        next.installedProviderIds !== undefined && acceptInstallationScan(request);
      setData((current) => ({
        ...next,
        installedProviderIds: installScanIsCurrent
          ? next.installedProviderIds
          : current.installedProviderIds,
        featureFlags: featureFlagsAreCurrent
          ? next.featureFlags
          : current.featureFlags,
      }));
    }
    setReady(true);
  };
  const loadTranscript = async (id: string) => {
    active.current = id;
    if (loading.current.has(id)) return;
    loading.current.add(id);
    live.current[id] = [];
    try {
      const memory = hydrated.current.has(id) && cached.current[id];
      let t = memory || (await readTranscriptCache(id)) || emptyTranscript();
      if (!memory && t.lastSequence > 0) {
        const boundary = await call<SessionEvent[]>("get_events", {
          sessionId: id,
          after: t.lastSequence - 1,
          limit: 1,
        });
        // A restored/replaced event log may be older than the local cache.
        if (boundary[0]?.sequence !== t.lastSequence) t = emptyTranscript();
      }
      let after = t.lastSequence;
      const replay = async (events: SessionEvent[]) => {
        let started = performance.now();
        for (let i = 0; i < events.length; i++) {
          if (performance.now() - started >= 8) {
            // A resolved promise only yields to microtasks. Use a task boundary
            // so WebKit can paint and process chat switches during cold replay.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            started = performance.now();
          }
          t = reduceEvent(t, events[i]);
        }
      };
      let needsReplay = true;
      if (!memory) {
        const checkpoint = t;
        if (checkpoint.lastSequence > 0) {
          visible.current.add(id);
          publishTranscripts({ ...cached.current, [id]: checkpoint });
        }
        const recent = await call<RecentEvents>("get_recent_events", { sessionId: id });
        needsReplay = recent.hasEarlier &&
          (recent.events.at(-1)?.sequence ?? 0) > checkpoint.lastSequence;
        if (needsReplay) {
          t = emptyTranscript();
          await replay(recent.events);
          await replay(live.current[id] ?? []);
          visible.current.add(id);
          publishTranscripts({ ...cached.current, [id]: t });
          // Let the newest turns paint before rebuilding the older prefix.
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          t = checkpoint;
          after = checkpoint.lastSequence;
        } else await replay(recent.events);
      }
      while (needsReplay) {
        const events = await call<SessionEvent[]>("get_events", {
          sessionId: id,
          after,
          limit: 5000,
        });
        await replay(events);
        if (events.length < 5000) break;
        after = events.at(-1)!.sequence;
      }
      await replay(live.current[id] ?? []);
      const wasHydrated = hydrated.current.has(id);
      hydrated.current.add(id);
      visible.current.add(id);
      if (!wasHydrated || cached.current[id] !== t)
        publishTranscripts({ ...cached.current, [id]: t });
      // Persist after publishing so opening the chat never waits for a write.
      void writeTranscriptCache(id, t);
    } catch (e) {
      setError(String(e));
    } finally {
      loading.current.delete(id);
      delete live.current[id];
    }
  };
  useEffect(() => {
    let disposed = false;
    const off: (() => void)[] = [];
    if (desktop) {
      (async () => {
        for (const [name, handler] of [
          [
            "project-changed",
            () => { void refresh().catch((e) => setError(String(e))); },
          ],
          [
            "session-changed",
            (payload: SessionRecord) => updateSession(payload),
          ],
          [
            "pull-request-changed",
            (payload: PullRequestSnapshot) => rememberPullRequest(payload),
          ],
          [
            "feature-flags-changed",
            (payload: FeatureFlagsState) => updateFeatureFlags(payload),
          ],
          [
            "subagent-activity-changed",
            (payload: { sessionId: string; workers: ActiveSubagent[] }) => {
              setSubagentActivity((current) => ({
                ...current,
                [payload.sessionId]: payload.workers,
              }));
            },
          ],
          [
            "session-event",
            (payload: SessionEvent) => {
              pending.current.push(payload);
              if (loading.current.has(payload.sessionId))
                live.current[payload.sessionId]?.push(payload);
            },
          ],
          [
            "storage-error",
            (payload: string) => setError(`Storage error: ${payload}`),
          ],
        ] as const) {
          const stop = await listen(name, (e) => handler(e.payload as never));
          if (disposed) stop();
          else off.push(stop);
        }
        await refresh();
      })().catch((e) => setError(String(e)));
    }
    const timer = setInterval(() => {
      if (!pending.current.length) return;
      const events = pending.current.splice(0);
      const next = { ...cached.current };
      let changed = false;
      for (const event of events) {
        if (loading.current.has(event.sessionId) && !visible.current.has(event.sessionId)) continue;
        const previous = next[event.sessionId];
        const transcript = reduceEvent(previous ?? emptyTranscript(), event);
        if (transcript === previous) continue;
        next[event.sessionId] = transcript;
        changed = true;
      }
      if (changed) publishTranscripts(next);
    }, 50);
    return () => {
      disposed = true;
      off.forEach((f) => f());
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!desktop || !ready) return;
    let active = true;
    const onFocus = () => {
      const request = ++installationScan.current.started;
      void call<string[]>("list_installed_providers").then(
        (installedProviderIds) => {
          if (!active || !acceptInstallationScan(request)) return;
          setData((current) => {
            const previous = current.installedProviderIds;
            if (
              previous?.length === installedProviderIds.length &&
              previous.every((id, index) => id === installedProviderIds[index])
            ) {
              return current;
            }
            return { ...current, installedProviderIds };
          });
        },
        () => { /* Keep the last verified availability if the scan fails. */ },
      );
    };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [ready]);
  useEffect(() => {
    const installed = data.installedProviderIds;
    const previous = previousInstalledProviders.current;
    previousInstalledProviders.current = installed;
    if (!installed || !previous) return;
    for (const id of previous) {
      if (!installed.includes(id)) invalidateProviderConfig(id);
    }
  }, [data.installedProviderIds]);
  useEffect(() => {
    for (const session of data.sessions) configuration.observe(session);
  }, [data.sessions, configuration]);
  const reportedActiveSession = useRef<string | null>(null);
  useEffect(() => {
    if (!desktop || !autoReconnect || reportedActiveSession.current === activeSessionId) return;
    reportedActiveSession.current = activeSessionId;
    void call("set_active_session", { sessionId: activeSessionId }).catch(() => {});
  }, [activeSessionId, autoReconnect]);
  useEffect(() => {
    if (!desktop || !ready || !autoReconnect) return;
    // Opening the app should not launch an agent for every saved chat.
    const session = data.sessions.find((s) => s.id === activeSessionId);
    if (session) {
      void reconnect.current.restore(session, async (sessionId) => {
        updateSession(await call<SessionRecord>("reconnect", { sessionId }));
      });
    }
  }, [ready, data.sessions, autoReconnect, activeSessionId]);
  return (
    <Context.Provider
      value={{
        data,
        ready,
        refresh,
        transcripts,
        loadedTranscripts: new Set(hydrated.current),
        visibleTranscripts: new Set(visible.current),
        activeSubagents,
        loadTranscript,
        setActiveSession,
        error,
        setError,
        updateSession,
        configuration,
        pullRequests,
        rememberPullRequest,
        updateFeatureFlags,
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useStore() {
  const value = useContext(Context);
  if (!value) throw new Error("Missing store");
  return value;
}
