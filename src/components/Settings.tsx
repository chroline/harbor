import { ThinkingIndicatorGlyph } from "./ui/thinking-indicator";
import { rem } from "@/lib/units";
import { Tabs, TabsList, TabItem } from "./ui/tabs";
import { Badge } from "./ui/badge";
import { SurfaceProvider } from "@/lib/surface-context";
import { useEffect, useId, useRef, useState } from "react";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import {
  ChevronDown,
  GitBranch,
  Layers,
  Monitor,
  Moon,
  PlugZap,
  Sun,
} from "@/lib/icons";
import { Button } from "./ui/button";
import { Picker } from "./fluid";
import { Switch } from "./ui/switch";
import { providerGlyph } from "./shared";
import { ProviderEditor } from "./ProviderEditor";
import { useStore } from "../lib/store";
import { call, desktop, json } from "../lib/api";
import { record, str } from "../lib/protocol";
import {
  availableProviders,
  defaultModelSelections,
  readDefaultAgent,
} from "../lib/providers";
import {
  providerModelChoices,
  selectProviderConfig,
  useProviderConfig,
} from "../lib/provider-config";
import { skylineCities, skylineCity } from "../lib/skyline-city";
import { skylineTimesOfDay, skylineTimeOfDay } from "../lib/skyline-period";
import { timeForTheme, useSkylineTheme } from "../lib/skyline-theme";
import type { EditorChoice } from "../lib/bindings/EditorChoice";
import type { FeatureFlags } from "../lib/bindings/FeatureFlags";
import type { FeatureFlagsState } from "../lib/bindings/FeatureFlagsState";
import type { GithubAccount } from "../lib/bindings/GithubAccount";
import type { LinearAccount } from "../lib/bindings/LinearAccount";
import {
  FEATURE_FLAG_DEFINITIONS,
  applyFeatureFlags,
  equalFeatureFlags,
  useFeatureFlags,
} from "../lib/feature-flags";

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  )
    return error.message;
  return String(error);
}

function readGithub(value: unknown): GithubAccount | null {
  if (!value || typeof value !== "object") return null;
  const account = value as Partial<GithubAccount>;
  if (typeof account.connected !== "boolean") return null;
  return {
    connected: account.connected,
    login: typeof account.login === "string" && account.login ? account.login : null,
    hint: typeof account.hint === "string" ? account.hint : null,
  };
}

function readLinear(value: unknown): boolean | null {
  if (!value || typeof value !== "object") return null;
  const account = value as Partial<LinearAccount>;
  return typeof account.connected === "boolean" ? account.connected : null;
}

function Connections() {
  const { data, refresh, setError } = useStore();
  const [github, setGithub] = useState<GithubAccount | null>(null);
  const [linearConnected, setLinearConnected] = useState<boolean | null>(
    typeof data.linearConnected === "boolean" ? data.linearConnected : null,
  );
  const [linearKey, setLinearKey] = useState("");
  const [linearError, setLinearError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const accountRead = useRef(0);
  const linearErrorId = useId();

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    const read = accountRead.current;
    void call<GithubAccount>("github_account")
      .then((account) => {
        const next = readGithub(account);
        if (active && next) setGithub(next);
      })
      .catch((error) => {
        if (active) setError(errorText(error));
      });
    void call<LinearAccount>("linear_account")
      .then((account) => {
        const connected = readLinear(account);
        if (active && accountRead.current === read && connected !== null)
          setLinearConnected(connected);
      })
      .catch((error) => {
        if (active) setError(errorText(error));
      });
    return () => {
      active = false;
    };
  }, [setError]);

  const runLinear = async (action: "save" | "disconnect") => {
    if (inFlight.current) return;
    inFlight.current = true;
    accountRead.current += 1;
    setBusy(true);
    setLinearError(null);
    let changed = false;
    try {
      if (action === "save") {
        await call("save_linear_key", { key: linearKey });
        changed = true;
        setLinearKey("");
        setLinearConnected(true);
      } else {
        await call("disconnect_linear");
        changed = true;
        setLinearKey("");
        setLinearConnected(false);
      }
      await refresh();
    } catch (error) {
      if (changed) setError(errorText(error));
      else setLinearError(errorText(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const githubDetail = !desktop
    ? "Open the desktop app to check the GitHub CLI."
    : !github
      ? "Checking GitHub…"
      : github.connected
        ? github.login
          ? `Signed in as ${github.login}`
          : "Signed in"
        : (github.hint ?? "");
  const linearDetail = !desktop
    ? "Open the desktop app to save a Linear API key."
    : linearConnected === null
      ? "Checking Linear…"
      : linearConnected
        ? "A personal API key is saved on this Mac."
        : "Personal API key. Harbor stores it on this Mac and leaves it out of settings.";

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h2>Connections</h2>
      </div>
      <SurfaceProvider value={2}>
        <div className="settings-card">
          <div className="setting-row">
            <div className="setting-row-lead">
              <span className="setting-icon-badge" aria-hidden="true">
                <GitBranch size={rem(15)} />
              </span>
              <div className="setting-row-copy">
                <div className="setting-row-heading">
                  <strong>GitHub</strong>
                  {desktop && github && (
                    <Badge
                      variant="dot"
                      size="compact"
                      color={github.connected ? "green" : "gray"}
                    >
                      {github.connected ? "Connected" : "Not signed in"}
                    </Badge>
                  )}
                </div>
                <p>{githubDetail}</p>
              </div>
            </div>
          </div>
          <div className="setting-row">
            <div className="setting-row-lead">
              <span className="setting-icon-badge" aria-hidden="true">
                <Layers size={rem(15)} />
              </span>
              <div className="setting-row-copy">
                <div className="setting-row-heading">
                  <strong>Linear</strong>
                  {desktop && linearConnected !== null && (
                    <Badge
                      variant="dot"
                      size="compact"
                      color={linearConnected ? "green" : "gray"}
                    >
                      {linearConnected ? "Connected" : "Not connected"}
                    </Badge>
                  )}
                </div>
                <p>{linearDetail}</p>
                {linearError && (
                  <div id={linearErrorId} role="alert">
                    {linearError}
                  </div>
                )}
              </div>
            </div>
            {desktop && linearConnected === false && (
              <form
                className="settings-inline-field settings-connection-actions"
                data-invalid={linearError ? "true" : undefined}
                onSubmit={(event) => {
                  event.preventDefault();
                  void runLinear("save");
                }}
              >
                <input
                  aria-label="Linear API key"
                  aria-invalid={linearError ? true : undefined}
                  aria-describedby={linearError ? linearErrorId : undefined}
                  className="settings-inline-input"
                  type="password"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  placeholder="Personal API key"
                  value={linearKey}
                  disabled={busy}
                  onChange={(event) => {
                    setLinearKey(event.target.value);
                    if (linearError) setLinearError(null);
                  }}
                />
                <Button
                  className="settings-inline-action"
                  type="submit"
                  size="compact"
                  variant={linearKey.trim() ? "primary" : "secondary"}
                  loading={busy}
                >
                  Save
                </Button>
              </form>
            )}
            {desktop && linearConnected === true && (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void runLinear("disconnect")}
              >
                Disconnect
              </Button>
            )}
          </div>
        </div>
      </SurfaceProvider>
    </section>
  );
}

function FeatureFlagsSection() {
  const { data, refresh, setError, updateFeatureFlags } = useStore();
  const liveFlags = useFeatureFlags();
  const state = data.featureFlags;
  const applied = state?.flags ?? liveFlags;
  const yamlPath = state?.path ?? "feature-flags.yaml";
  const stateError = state?.error ?? null;
  const [draft, setDraft] = useState<FeatureFlags>(() => ({ ...applied }));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const lastApplied = useRef<FeatureFlags>(applied);
  const inFlight = useRef(false);

  useEffect(() => {
    if (equalFeatureFlags(lastApplied.current, applied)) return;
    const hadUneditedDraft = equalFeatureFlags(draft, lastApplied.current);
    lastApplied.current = applied;
    if (hadUneditedDraft) setDraft({ ...applied });
  }, [applied, draft]);

  const dirty = !equalFeatureFlags(draft, applied);

  const applyAndSave = async () => {
    if (saving || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setSaveError(null);
    setSavedNotice(false);
    let savedFlags = false;
    try {
      if (desktop) {
        const saved = await call<FeatureFlagsState>("save_feature_flags", {
          flags: draft,
        });
        const next: FeatureFlagsState = saved ?? {
          flags: { ...draft },
          path: yamlPath,
        };
        lastApplied.current = next.flags;
        setDraft({ ...next.flags });
        updateFeatureFlags?.(next);
        applyFeatureFlags(next.flags);
        savedFlags = true;
        setSavedNotice(true);
        await refresh();
      } else {
        const next: FeatureFlagsState = {
          flags: { ...draft },
          path: yamlPath,
        };
        lastApplied.current = next.flags;
        setDraft({ ...next.flags });
        updateFeatureFlags?.(next);
        applyFeatureFlags(next.flags);
        savedFlags = true;
        setSavedNotice(true);
      }
    } catch (error) {
      if (savedFlags) setError(errorText(error));
      else setSaveError(errorText(error));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  return (
    <section className="settings-section">
      <div className="settings-section-head">
        <h2>Feature flags</h2>
        <p className="settings-flag-path">
          <code>{yamlPath}</code>
        </p>
      </div>
      <SurfaceProvider value={2}>
        <div className="settings-card">
          {FEATURE_FLAG_DEFINITIONS.map((flag) => (
            <div key={flag.key} className="setting-row">
              <div className="setting-row-copy">
                <div className="setting-row-heading">
                  <strong>{flag.label}</strong>
                  <code className="settings-flag-key">{flag.key}</code>
                </div>
                <p>{flag.description}</p>
              </div>
              <Switch
                label={flag.label}
                labelHidden
                checked={draft[flag.key]}
                disabled={saving}
                onToggle={() => {
                  setSavedNotice(false);
                  setSaveError(null);
                  setDraft((current) => ({
                    ...current,
                    [flag.key]: !current[flag.key],
                  }));
                }}
              />
            </div>
          ))}
        </div>
      </SurfaceProvider>
      <div className="settings-flag-bar">
        {saveError || stateError ? (
          <div role="alert" className="settings-flag-error">
            {saveError ?? stateError}
          </div>
        ) : savedNotice ? (
          <span role="status" className="settings-flag-status">
            Saved &amp; applied
          </span>
        ) : null}
        <div className="settings-flag-actions">
          <Button
            variant="secondary"
            size="compact"
            disabled={saving || !dirty}
            onClick={() => {
              setDraft({ ...applied });
              setSaveError(null);
              setSavedNotice(false);
            }}
          >
            Discard
          </Button>
          <Button
            size="compact"
            disabled={saving || (!dirty && !stateError)}
            onClick={() => void applyAndSave()}
          >
            {saving ? "Saving…" : "Save & apply"}
          </Button>
        </div>
      </div>
    </section>
  );
}

export function Settings() {
  const { data, refresh, setError } = useStore();
  const settings = record(data.settings);
  const resolvedTheme = useSkylineTheme();
  const theme = settings.theme === "light" || settings.theme === "dark" ? settings.theme : resolvedTheme;
  const editor = str(settings.editor);
  const [editors, setEditors] = useState<EditorChoice[]>([]);
  const [loadingEditors, setLoadingEditors] = useState(desktop);
  const selectedEditor =
    editors.find(
      (choice) =>
        choice.value === editor ||
        choice.label.toLowerCase() === editor.toLowerCase(),
    )?.value ?? "";
  const [selected, setSelected] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [themeResetKey, setThemeResetKey] = useState(0);
  const installedProviders = availableProviders(data);
  const defaultProviders =
    installedProviders.length > 0 ? installedProviders : data.providers;
  const configuredDefault = readDefaultAgent(settings);
  const defaultAgent =
    defaultProviders.find((p) => p.id === configuredDefault.providerId) ??
    defaultProviders[0];
  const savedDefaultModel =
    defaultAgent && configuredDefault.providerId === defaultAgent.id
      ? configuredDefault.model
      : null;
  const defaultModelConfig = useProviderConfig(
    defaultAgent,
    desktop && !!defaultAgent,
    defaultModelSelections(configuredDefault, defaultAgent?.id),
  );
  const modelInfo = providerModelChoices(defaultModelConfig.config);
  const AGENT_DEFAULT_MODEL = "__agent_default__";
  const modelItems = [
    { value: AGENT_DEFAULT_MODEL, label: "Agent default" },
    ...modelInfo.choices.map((choice) => ({
      value: choice.value,
      label: choice.name,
    })),
    ...(savedDefaultModel &&
    !modelInfo.choices.some((choice) => choice.value === savedDefaultModel.value)
      ? [{ value: savedDefaultModel.value, label: savedDefaultModel.name }]
      : []),
  ];
  const selectedDefaultModel = savedDefaultModel?.value ?? AGENT_DEFAULT_MODEL;
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void call<EditorChoice[]>("list_editors")
      .then((choices) => {
        if (active) setEditors(choices);
      })
      .catch((error) => {
        if (active) setError(String(error));
      })
      .finally(() => {
        if (active) setLoadingEditors(false);
      });
    return () => {
      active = false;
    };
  }, [setError]);
  const savePatch = async (
    patch: Record<string, unknown>,
    onSaved?: () => void,
  ) => {
    if (saving) return;
    setSaving(true);
    try {
      if (
        patch.notifications === true &&
        desktop &&
        !(await isPermissionGranted()) &&
        (await requestPermission()) !== "granted"
      ) {
        throw new Error(
          "Notifications are disabled in macOS System Settings. Allow Harbor notifications to enable them.",
        );
      }
      await call("save_settings", {
        settings: json({ ...settings, ...patch }),
      });
      onSaved?.();
      await refresh();
    } catch (e) {
      if ("theme" in patch) setThemeResetKey((n) => n + 1);
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };
  const save = (key: string, value: unknown) => savePatch({ [key]: value });
  return (
    <div className="settings-page page-width">
      <header className="settings-header">
        <h1>Settings</h1>
      </header>
      {defaultProviders.length > 0 && defaultAgent && (
        <section className="settings-section">
          <div className="settings-section-head">
            <h2>Default agent</h2>
          </div>
          <SurfaceProvider value={2}>
            <div className="settings-card">
              <div className="setting-row">
                <div className="setting-row-copy">
                  <strong>Agent</strong>
                </div>
                <Picker
                  label="Default agent"
                  className="editor-setting"
                  value={defaultAgent.id}
                  icon={providerGlyph(defaultAgent.id)}
                  items={defaultProviders.map((provider) => ({
                    value: provider.id,
                    label: provider.name,
                    icon: providerGlyph(provider.id),
                  }))}
                  disabled={saving}
                  onValueChange={(id) => {
                    if (id !== defaultAgent.id || savedDefaultModel !== null) {
                      void savePatch({
                        defaultProvider: id,
                        defaultModel: null,
                      });
                    }
                  }}
                />
              </div>
              <div className="setting-row">
                <div className="setting-row-copy">
                  <strong>Model</strong>
                </div>
                <Picker
                  label="Default model"
                  className="editor-setting"
                  searchable
                  value={
                    defaultModelConfig.busy && !savedDefaultModel
                      ? ""
                      : selectedDefaultModel
                  }
                  icon={
                    defaultModelConfig.busy ? ThinkingIndicatorGlyph : undefined
                  }
                  placeholder={
                    !desktop
                      ? "Open desktop app"
                      : defaultModelConfig.busy
                        ? "Loading models…"
                        : "Agent default"
                  }
                  items={modelItems}
                  disabled={saving || !desktop || defaultModelConfig.busy}
                  onValueChange={(value) => {
                    if (value === AGENT_DEFAULT_MODEL) {
                      if (savedDefaultModel !== null) {
                        void savePatch({
                          defaultProvider: defaultAgent.id,
                          defaultModel: null,
                        });
                      }
                      return;
                    }
                    const choice = modelInfo.choices.find(
                      (item) => item.value === value,
                    );
                    const nextModel = {
                      optionId: modelInfo.optionId,
                      value,
                      name: choice?.name ?? value,
                    };
                    void savePatch(
                      {
                        defaultProvider: defaultAgent.id,
                        defaultModel: nextModel,
                      },
                      () => {
                        selectProviderConfig(
                          defaultAgent,
                          nextModel.optionId,
                          nextModel.value,
                        );
                      },
                    );
                  }}
                />
              </div>
            </div>
          </SurfaceProvider>
        </section>
      )}
      <section className="settings-section">
        <div className="settings-section-head">
          <h2>Agent connections</h2>
        </div>
        {data.providers.length > 0 && (
          <SurfaceProvider value={2}>
            <div className="settings-card">
              <div className="settings-agent-list">
                {data.providers.map((provider) => {
                  const Icon = providerGlyph(provider.id);
                  const isOpen = selected === provider.id;
                  return (
                    <div
                      key={provider.id}
                      className="settings-agent-item"
                      data-open={isOpen ? "true" : undefined}
                    >
                      <button
                        type="button"
                        className="settings-agent-trigger"
                        aria-expanded={isOpen}
                        onClick={() =>
                          setSelected((current) =>
                            current === provider.id ? null : provider.id,
                          )
                        }
                      >
                        <span className="setting-icon-badge" aria-hidden="true">
                          <Icon size={rem(16)} />
                        </span>
                        <span className="settings-agent-meta">
                          <strong>{provider.name}</strong>
                        </span>
                        <span className="settings-agent-action" aria-hidden="true">
                          <span>{isOpen ? "Editing" : "Configure"}</span>
                          <ChevronDown
                            size={rem(14)}
                            className="settings-agent-chevron"
                          />
                        </span>
                      </button>
                      {isOpen && (
                        <div className="settings-agent-editor-wrap">
                          <ProviderEditor
                            key={provider.id}
                            provider={provider}
                            embedded
                            onSaved={refresh}
                            onDone={() => {
                              setSelected(null);
                            }}
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </SurfaceProvider>
        )}
      </section>
      <Connections />
      <section className="settings-section">
        <div className="settings-section-head">
          <h2>Appearance</h2>
        </div>
        <SurfaceProvider value={2}>
          <div className="settings-card">
            <div className="setting-row">
              <div className="setting-row-copy">
                <strong>Theme</strong>
              </div>
              <Tabs
                key={themeResetKey}
                size="compact"
                className="theme-segmented"
                value={str(settings.theme, "dark")}
                onValueChange={(value) => {
                  if (value !== str(settings.theme, "dark"))
                    void save("theme", value);
                }}
              >
                <TabsList aria-label="Theme" className="w-full">
                  <TabItem value="dark" icon={Moon} label="Dark" disabled={saving} className="flex-1 justify-center" />
                  <TabItem value="light" icon={Sun} label="Light" disabled={saving} className="flex-1 justify-center" />
                  <TabItem value="system" icon={Monitor} label="System" disabled={saving} className="flex-1 justify-center" />
                </TabsList>
              </Tabs>
            </div>
            <div className="setting-row">
              <div className="setting-row-copy">
                <strong>Background city</strong>
              </div>
              <Picker
                label="Background city"
                className="editor-setting"
                value={skylineCity(settings.skylineCity)}
                items={skylineCities}
                disabled={saving}
                onValueChange={(value) => {
                  if (value !== skylineCity(settings.skylineCity))
                    void save("skylineCity", value);
                }}
              />
            </div>
            <div className="setting-row">
              <div className="setting-row-copy">
                <strong>Time of day</strong>
              </div>
              <Picker
                label="Time of day"
                className="editor-setting"
                value={timeForTheme(
                  skylineTimeOfDay(settings.skylineTimeOfDay),
                  theme,
                )}
                items={skylineTimesOfDay.filter(
                  ({ value }) =>
                    value === "automatic" ||
                    timeForTheme(value, theme) === value,
                )}
                disabled={saving}
                onValueChange={(value) => {
                  if (value !== skylineTimeOfDay(settings.skylineTimeOfDay))
                    void save("skylineTimeOfDay", value);
                }}
              />
            </div>
          </div>
        </SurfaceProvider>
      </section>
      <section className="settings-section">
        <div className="settings-section-head">
          <h2>Workspace</h2>
        </div>
        <SurfaceProvider value={2}>
          <div className="settings-card">
            <div className="setting-row">
              <div className="setting-row-copy">
                <strong>Desktop notifications</strong>
              </div>
              <Switch
                disabled={saving}
                checked={settings.notifications === true}
                label="Desktop notifications"
                labelHidden
                onToggle={() =>
                  void save("notifications", settings.notifications !== true)
                }
              />
            </div>
            <div className="setting-row">
              <div className="setting-row-copy">
                <strong>External editor</strong>
              </div>
              <Picker
                label="External editor"
                className="editor-setting"
                value={selectedEditor}
                items={editors}
                icon={loadingEditors ? ThinkingIndicatorGlyph : undefined}
                placeholder={
                  !desktop
                    ? "Open desktop app"
                    : loadingEditors
                      ? "Finding editors…"
                      : editors.length
                        ? "Select editor"
                        : "No editors found"
                }
                disabled={saving || loadingEditors || !editors.length}
                onValueChange={(value) => {
                  if (value !== editor) void save("editor", value);
                }}
              />
            </div>
            <div className="setting-row">
              <div className="setting-row-copy">
                <strong>Keep working in the background</strong>
                <p>
                  {settings.keepInBackground !== false
                    ? "Closing the window keeps agents running in the menu bar."
                    : "Closing the window stops agents and quits Harbor."}
                </p>
              </div>
              <Switch
                label="Keep working in the background"
                labelHidden
                checked={settings.keepInBackground !== false}
                disabled={saving}
                onToggle={() =>
                  void save(
                    "keepInBackground",
                    settings.keepInBackground === false,
                  )
                }
              />
            </div>
          </div>
        </SurfaceProvider>
      </section>
      <FeatureFlagsSection />
      <div className="settings-footnote">
        <PlugZap size={rem(14)} />
        <span>
          Harbor 0.5.0
          <span className="separator-dot">·</span> ACP v1
        </span>
        {!desktop && <span className="settings-preview-pill">Browser preview</span>}
      </div>
    </div>
  );
}
