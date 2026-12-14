import { isAdapterId, DEFAULT_ADAPTER_ID } from "../adapters";
import type { Bootstrap } from "./bindings/Bootstrap";
import type { SupportedProviderId } from "./bindings/SupportedProviderId";
export function isSupportedProvider(id: string): id is SupportedProviderId {
  return isAdapterId(id);
}
export function supportedProviderId(id: string): SupportedProviderId {
  if (!isSupportedProvider(id)) throw new Error(`Unsupported provider: ${id}`);
  return id;
}
export function defaultProvider(id?: string): SupportedProviderId {
  return id && isSupportedProvider(id) ? id : DEFAULT_ADAPTER_ID;
}

type ProviderCatalog = Pick<Bootstrap, "providers" | "installedProviderIds">;

export function availableProviders(data: ProviderCatalog) {
  const installed = data.installedProviderIds;
  return installed
    ? data.providers.filter((provider) => installed.includes(provider.id))
    : data.providers;
}

export function preferredAvailableProvider(data: ProviderCatalog, preferred: string) {
  const providers = availableProviders(data);
  return providers.find((provider) => provider.id === preferred) ?? providers[0];
}

export type DefaultModelPreference = {
  optionId: string;
  value: string;
  name: string;
};

export type DefaultAgentPreference = {
  providerId: SupportedProviderId;
  model: DefaultModelPreference | null;
};

export function readDefaultAgent(
  settings: Record<string, unknown>,
): DefaultAgentPreference {
  const providerId = defaultProvider(
    typeof settings.defaultProvider === "string"
      ? settings.defaultProvider
      : undefined,
  );
  const raw = settings.defaultModel;
  let model: DefaultModelPreference | null = null;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const candidate = raw as Record<string, unknown>;
    if (
      typeof candidate.optionId === "string" &&
      candidate.optionId &&
      typeof candidate.value === "string" &&
      candidate.value
    ) {
      model = {
        optionId: candidate.optionId,
        value: candidate.value,
        name:
          typeof candidate.name === "string" && candidate.name
            ? candidate.name
            : candidate.value,
      };
    }
  }
  return { providerId, model };
}

export function defaultModelSelections(
  preference: DefaultAgentPreference,
  providerId?: string,
): Record<string, string | boolean> | undefined {
  if (!providerId || preference.providerId !== providerId || !preference.model)
    return undefined;
  return { [preference.model.optionId]: preference.model.value };
}
