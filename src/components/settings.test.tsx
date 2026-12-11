import { supportedProviders } from "../lib/bindings/supported-providers";
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Settings } from "./Settings";
import { ProviderConnectionButton } from "./ProviderConnectionButton";
import type { ProviderDefinition } from "../lib/bindings/ProviderDefinition";

const mock = vi.hoisted(() => ({
  call: vi.fn(),
  refresh: vi.fn(),
  setError: vi.fn(),
  settings: { editor: "/Applications/Zed.app" } as Record<string, unknown>,
  providers: [] as ProviderDefinition[],
  open: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: mock.open }));
vi.mock("../lib/api", () => ({
  desktop: true,
  call: mock.call,
  json: (value: unknown) => value,
}));
vi.mock("../lib/store", () => ({
  useStore: () => ({
    data: { providers: mock.providers, settings: mock.settings },
    refresh: mock.refresh,
    setError: mock.setError,
  }),
}));
beforeAll(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});
beforeEach(() => {
  vi.clearAllMocks();
  mock.settings = { editor: "/Applications/Zed.app" };
  mock.providers = [];
  mock.refresh.mockResolvedValue(undefined);
  mock.open.mockResolvedValue(null);
  mock.call.mockImplementation(async (command: string) =>
    command === "list_editors"
      ? [
          { value: "/Applications/Zed.app", label: "Zed" },
          { value: "/Applications/Local Editor.app", label: "Local Editor" },
        ]
      : undefined,
  );
});

const grok: ProviderDefinition = {
  id: "grok",
  name: "Grok Build",
  command: "grok",
  args: ["--no-auto-update", "agent", "stdio"],
  nativeCommand: "grok",
  installHint: "Install Grok Build",
  color: "sand",
};

it("configures a renamed Grok Build executable from the composer without changing its identity or arguments", async () => {
  mock.providers = [{ ...grok }];
  const user = userEvent.setup();
  render(<ProviderConnectionButton providerId="grok" />);
  await user.click(
    screen.getByRole("button", { name: "Configure executable" }),
  );
  expect(screen.getByRole("dialog").textContent).toContain(
    "Grok Build connection",
  );
  expect(
    screen.queryByRole("textbox", { name: "Native CLI executable" }),
  ).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Arguments" })).toBeNull();
  const command = screen.getByRole("textbox", { name: "Executable" });
  await user.clear(command);
  await user.type(command, "  local-grok  ");
  await user.click(screen.getByRole("button", { name: "Advanced" }));
  expect(
    (
      screen.getByRole("textbox", {
        name: "Native CLI executable",
      }) as HTMLInputElement
    ).value,
  ).toBe("  local-grok  ");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_provider", {
      provider: {
        ...grok,
        command: "local-grok",
        nativeCommand: "local-grok",
      },
    }),
  );
  expect(mock.refresh).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("browses for an executable and checks the saved provider", async () => {
  mock.providers = [{ ...grok }];
  mock.open.mockResolvedValue("/Applications/Local Tools/local-grok");
  mock.call.mockResolvedValue({
    status: "ready",
    message: "Connected and authenticated",
    path: "/Applications/Local Tools/local-grok",
    version: "1.0",
  });
  const user = userEvent.setup();
  render(<ProviderConnectionButton providerId="grok" />);
  await user.click(
    screen.getByRole("button", { name: "Configure executable" }),
  );
  await user.click(screen.getByRole("button", { name: "Browse…" }));
  expect(mock.open).toHaveBeenCalledWith({
    title: "Choose Grok Build executable",
    directory: false,
    multiple: false,
  });
  await user.click(screen.getByRole("button", { name: "Save and check" }));
  await screen.findByText("Connected");
  expect(mock.call).toHaveBeenCalledWith("save_provider", {
    provider: {
      ...grok,
      command: "/Applications/Local Tools/local-grok",
      nativeCommand: "/Applications/Local Tools/local-grok",
    },
  });
  expect(mock.call).toHaveBeenCalledWith("probe_provider", {
    providerId: "grok",
  });
  expect(mock.refresh).toHaveBeenCalledOnce();
});

it("preserves a separately configured native CLI when changing an ACP adapter", async () => {
  mock.providers = [{ ...grok, command: "grok-acp" }];
  const user = userEvent.setup();
  render(<Settings />);
  await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
  await user.click(screen.getByRole("option", { name: "Grok Build" }));
  const command = screen.getByRole("textbox", { name: "Executable" });
  await user.clear(command);
  await user.type(command, "custom-acp");
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_provider", {
      provider: { ...grok, command: "custom-acp" },
    }),
  );
});
afterEach(cleanup);

it("lists only discovered apps and saves the selected application", async () => {
  const user = userEvent.setup();
  render(<Settings />);
  await waitFor(() => expect(mock.call).toHaveBeenCalledWith("list_editors"));
  const picker = screen.getByRole("combobox", { name: "External editor" });
  await waitFor(() => expect(picker.textContent).toContain("Zed"));
  expect(
    screen.queryByRole("textbox", { name: "Editor executable" }),
  ).toBeNull();
  await user.click(picker);
  expect(screen.getAllByRole("option").map((item) => item.textContent)).toEqual(
    ["Zed", "Local Editor"],
  );
  await user.click(screen.getByRole("option", { name: "Local Editor" }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_settings", {
      settings: { editor: "/Applications/Local Editor.app" },
    }),
  );
});

it("disables the dropdown when no text editors are detected", async () => {
  mock.call.mockResolvedValue([]);
  render(<Settings />);
  const picker = screen.getByRole("combobox", { name: "External editor" });
  await waitFor(() => expect(picker.textContent).toContain("No editors found"));
  expect(picker.hasAttribute("disabled")).toBe(true);
});

it.each([
  ["Los Angeles", "la"],
  ["New York City", "nyc"],
])("saves %s without replacing other settings", async (label, value) => {
  const user = userEvent.setup();
  render(<Settings />);
  const picker = screen.getByRole("combobox", { name: "Background city" });
  expect(picker.textContent).toContain("San Francisco");
  await user.click(picker);
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["San Francisco", "Los Angeles", "New York City"]);
  await user.click(screen.getByRole("option", { name: label }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_settings", {
      settings: { editor: "/Applications/Zed.app", skylineCity: value },
    }),
  );
  expect(mock.refresh).toHaveBeenCalled();
});

it("shows a previously saved city when settings opens", () => {
  mock.settings.skylineCity = "nyc";
  render(<Settings />);
  expect(
    screen.getByRole("combobox", { name: "Background city" }).textContent,
  ).toContain("New York City");
});

it.each([
  ["Dawn", "dawn"],
  ["Day", "day"],
  ["Sunset", "sunset"],
  ["Night", "night"],
  ["Automatic", "automatic"],
])("saves %s time of day and restores it when settings reopens", async (label, value) => {
  mock.settings = { ...mock.settings, theme: value === "sunset" || value === "night" ? "dark" : "light", skylineCity: "nyc", skylineTimeOfDay: value === "automatic" ? "day" : "automatic" };
  const user = userEvent.setup();
  const { unmount } = render(<Settings />);
  await user.click(screen.getByRole("combobox", { name: "Time of day" }));
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    ...(mock.settings.theme === "light" ? ["Automatic", "Dawn", "Day"] : ["Automatic", "Sunset", "Night"]),
  ]);
  await user.click(screen.getByRole("option", { name: label }));
  await waitFor(() => expect(mock.call).toHaveBeenCalledWith("save_settings", {
    settings: { ...mock.settings, skylineTimeOfDay: value },
  }));
  expect(mock.refresh).toHaveBeenCalled();
  unmount();
  mock.settings.skylineTimeOfDay = value;
  render(<Settings />);
  expect(screen.getByRole("combobox", { name: "Time of day" }).textContent).toContain(label);
});

it.each([undefined, null, "invalid"])("shows Automatic for missing or invalid time of day %s", (value) => {
  mock.settings.skylineTimeOfDay = value;
  render(<Settings />);
  expect(screen.getByRole("combobox", { name: "Time of day" }).textContent).toContain("Automatic");
});

it("offers exactly the supported providers without custom-agent creation", async () => {
  mock.providers = supportedProviders;
  const user = userEvent.setup();
  render(<Settings />);
  expect(screen.queryByRole("button", { name: "Custom agent" })).toBeNull();
  await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["OpenAI Codex", "Claude Code", "Grok Build", "OpenCode", "Google Antigravity"]);
});

it("saves Antigravity auto-approval as a launch argument and can turn it back off", async () => {
  const antigravity = supportedProviders.find((provider) => provider.id === "antigravity")!;
  const launch = { ...antigravity, args: ["acp", "--sandbox"] };
  mock.providers = [launch, grok];
  const defaultCall = mock.call.getMockImplementation();
  mock.call.mockImplementation(async (command, args) => {
    if (command !== "save_provider") return defaultCall?.(command, args);
    const { provider } = args as { provider: ProviderDefinition };
    mock.providers = [provider, grok];
  });
  const user = userEvent.setup();
  render(<Settings />);
  const chooseAntigravity = async () => {
    await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
    await user.click(screen.getByRole("option", { name: "Google Antigravity" }));
    return screen.getByRole("switch", { name: "Auto-approve tool requests" });
  };

  const enable = await chooseAntigravity();
  expect(enable.getAttribute("aria-checked")).toBe("false");
  await user.click(enable);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(enable.isConnected).toBe(false));
  expect(mock.call).toHaveBeenCalledWith("save_provider", {
    provider: { ...launch, args: ["acp", "--sandbox", "--dangerously-skip-permissions"] },
  });

  const disable = await chooseAntigravity();
  expect(disable.getAttribute("aria-checked")).toBe("true");
  await user.click(disable);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(disable.isConnected).toBe(false));
  expect(mock.call).toHaveBeenLastCalledWith("save_provider", { provider: launch });

  await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
  await user.click(screen.getByRole("option", { name: "Grok Build" }));
  expect(screen.queryByRole("switch", { name: "Auto-approve tool requests" })).toBeNull();
});

it("keeps the provider draft and shows save failure in the form, then permits retry", async () => {
  const user = userEvent.setup();
  mock.providers = [grok];
  render(<Settings />);
  await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
  await user.click(screen.getByRole("option", { name: "Grok Build" }));
  await user.clear(screen.getByRole("textbox", { name: "Executable" }));
  await user.type(
    screen.getByRole("textbox", { name: "Executable" }),
    "test-acp",
  );
  mock.call.mockImplementation(async (command: string) => {
    if (command === "save_provider") throw new Error("Could not save agent");
    return [];
  });
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not save agent",
  );
  expect(
    (
      screen.getByRole("textbox", {
        name: "Executable",
      }) as HTMLInputElement
    ).value,
  ).toBe("test-acp");
  expect(mock.setError).not.toHaveBeenCalled();
  mock.call.mockResolvedValue(undefined);
  await user.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Executable" })).toBeNull(),
  );
});
