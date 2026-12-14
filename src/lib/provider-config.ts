import { toast } from "../components/ui/toaster";
import { supportedProviderId } from "./providers";
import { useEffect, useSyncExternalStore } from "react";
import { call, desktop, json } from "./api";
import { array, options, record, str, values } from "./protocol";
import type { ProviderDefinition } from "./bindings/ProviderDefinition";
import type { ProviderConfiguration } from "./bindings/ProviderConfiguration";

type Entry = {
  config?: ProviderConfiguration;
  busy: boolean;
  error?: string;
  pending?: Record<string, string | boolean>;
};
const empty: Entry = { busy: false };
const entries = new Map<string, Entry>();
const generations = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
function publish(key: string, value: Entry) {
  entries.set(key, value);
  listeners.forEach((fn) => fn());
}
export function invalidateProviderConfig(providerId: string) {
  for (const key of entries.keys()) {
    if (JSON.parse(key)[0] === providerId) {
      generations.set(key, (generations.get(key) ?? 0) + 1);
      entries.delete(key);
    }
  }
  listeners.forEach((fn) => fn());
}
export function modelControls(config?: ProviderConfiguration) {
  return options(config?.configOptions).filter(
    (o) =>
      ["model", "thought_level", "model_config"].includes(o.category ?? "") ||
      /model|reasoning|effort/i.test(o.id),
  );
}
export function modelSelections(
  config?: ProviderConfiguration,
): Record<string, string | boolean> {
  const result = Object.fromEntries(
    modelControls(config).map((o) => [o.id, o.currentValue]),
  );
  const models = record(config?.models);
  if (
    !modelControls(config).some(
      (o) => o.category === "model" || o.id === "model",
    ) &&
    str(models.currentModelId)
  ) {
    result.__legacy_model = str(models.currentModelId);
  }
  return result;
}
/** Settings shown before launch must survive model changes and reach the session. */
export function configurationSelections(
  config?: ProviderConfiguration,
): Record<string, string | boolean> {
  const mode = record(config?.modes);
  return {
    ...modelSelections(config),
    ...(str(mode.currentModeId) &&
    !options(config?.configOptions).some(
      (o) => o.category === "mode" || o.id === "mode",
    )
      ? { __legacy_mode: str(mode.currentModeId) }
      : {}),
    ...Object.fromEntries(
      options(config?.configOptions).map((o) => [o.id, o.currentValue]),
    ),
  };
}
export function legacyModels(config?: ProviderConfiguration) {
  return array(record(config?.models).availableModels)
    .map(record)
    .map((m) => ({
      value: str(m.modelId),
      label: str(m.name, str(m.modelId)),
    }));
}
export function providerModelChoices(config?: ProviderConfiguration): {
  optionId: string;
  currentValue: string;
  choices: { value: string; name: string; description?: string }[];
} {
  const controls = options(config?.configOptions);
  const model = controls.find(
    (o) => o.category === "model" || o.id === "model",
  );
  if (model) {
    return {
      optionId: model.id,
      currentValue: str(model.currentValue),
      choices: values(model),
    };
  }
  const models = record(config?.models);
  return {
    optionId: "__legacy_model",
    currentValue: str(models.currentModelId),
    choices: array(models.availableModels)
      .map(record)
      .map((m) => ({
        value: str(m.modelId),
        name: str(m.name, str(m.modelId)),
        description: str(m.description),
      }))
      .filter((m) => m.value),
  };
}
async function load(
  key: string,
  provider: ProviderDefinition,
  selections: Record<string, string | boolean>,
) {
  const generation = generations.get(key) ?? 0;
  const previous = entries.get(key);
  if (previous?.busy) {
    publish(key, {
      ...previous,
      pending: { ...previous.pending, ...selections },
    });
    return;
  }
  publish(key, {
    ...previous,
    busy: true,
    error: undefined,
    pending: selections,
  });
  try {
    const config = await call<ProviderConfiguration>(
      "discover_provider_config",
      { providerId: supportedProviderId(provider.id), selections: json(selections) },
    );
    if ((generations.get(key) ?? 0) !== generation) return;
    const pending = entries.get(key)?.pending;
    publish(key, { config, busy: false });
    if (pending && pending !== selections)
      void load(key, provider, {
        ...configurationSelections(config),
        ...pending,
      });
  } catch (error) {
    if ((generations.get(key) ?? 0) !== generation) return;
    const message = String(error);
    const missingExecutable = `${provider.command} is not installed or executable.`;
    const description =
      message === `${missingExecutable} ${provider.installHint}`
        ? missingExecutable
        : message;
    publish(key, {
      config: previous?.config,
      busy: false,
      error: previous?.config ? undefined : description,
    });
    toast.error("Agent configuration failed", { description });
  }
}
type ProviderConfigState = Entry & {
  preview: boolean;
  selections: Record<string, string | boolean>;
  retry: () => void;
  set: (id: string, value: string | boolean) => void;
  cancel?: () => void;
  blocked?: () => boolean;
};
export function useProviderConfig(
  provider?: ProviderDefinition,
  enabled = true,
  initialSelections?: Record<string, string | boolean>,
): ProviderConfigState {
  const key = provider
    ? JSON.stringify([provider.id, provider.command, provider.args])
    : "";
  const entry = useSyncExternalStore(
    subscribe,
    () => entries.get(key) ?? empty,
  );
  const initialKey = initialSelections ? JSON.stringify(initialSelections) : "";
  useEffect(() => {
    if (desktop && enabled && provider && !entries.has(key))
      void load(
        key,
        provider,
        initialKey
          ? (JSON.parse(initialKey) as Record<string, string | boolean>)
          : {},
      );
  }, [key, enabled, entry, initialKey]);
  return {
    ...entry,
    preview: !desktop,
    selections: configurationSelections(entry.config),
    retry: () => {
      if (provider)
        void load(key, provider, {
          ...configurationSelections(entry.config),
          ...entry.pending,
        });
    },
    cancel: () => {
      if (!entries.get(key)?.busy)
        publish(key, { config: entry.config, busy: false });
    },
    blocked: () => {
      const s = entries.get(key);
      return !!s?.busy || !!(s?.error && s?.pending);
    },
    set: (id: string, value: string | boolean) => {
      if (provider)
        void load(key, provider, {
          ...configurationSelections(entries.get(key)?.config),
          ...entries.get(key)?.pending,
          [id]: value,
        });
    },
  };
}

/** Queue a selection on another provider's discovery so switching agents lands on it. */
export function selectProviderConfig(
  provider: ProviderDefinition,
  id: string,
  value: string | boolean,
) {
  if (!desktop) return;
  const key = JSON.stringify([provider.id, provider.command, provider.args]);
  const entry = entries.get(key);
  void load(key, provider, {
    ...configurationSelections(entry?.config),
    ...entry?.pending,
    [id]: value,
  });
}

export function missingModelMessage(config: ProviderConfiguration): string {
  const info = record(config.agentInfo);
  const name = str(info.title, str(info.name, "The connected agent"));
  const version = str(info.version);
  return `${name}${version ? ` ${version}` : ""} returned no model options. Check the executable version and provider sign-in.`;
}
