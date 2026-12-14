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
