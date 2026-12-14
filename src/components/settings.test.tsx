import { supportedProviders } from "../lib/bindings/supported-providers";
// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Settings } from "./Settings";
import type { ProviderDefinition } from "../lib/bindings/ProviderDefinition";

const mock = vi.hoisted(() => ({
  call: vi.fn(),
  refresh: vi.fn(),
  setError: vi.fn(),
  settings: { editor: "/Applications/Zed.app" } as Record<string, unknown>,
  providers: [] as ProviderDefinition[],
  linearConnected: false,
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
    data: {
      providers: mock.providers,
      settings: mock.settings,
      linearConnected: mock.linearConnected,
    },
    refresh: mock.refresh,
    setError: mock.setError,
  }),
}));

const editorChoices = [
  { value: "/Applications/Zed.app", label: "Zed" },
  { value: "/Applications/Local Editor.app", label: "Local Editor" },
];

function mockSettingsCommands(
  github: { connected: boolean; login: string | null; hint: string | null } = {
    connected: false,
    login: null,
    hint: "Run gh auth login.",
  },
  linearConnected = false,
  extra?: (command: string, args: unknown) => unknown,
) {
  mock.call.mockImplementation(async (command: string, args?: unknown) => {
    if (command === "list_editors") return editorChoices;
    if (command === "github_account") return github;
    if (command === "linear_account") return { connected: linearConnected };
    return extra?.(command, args);
  });
}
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
  mock.linearConnected = false;
  mock.refresh.mockResolvedValue(undefined);
  mock.open.mockResolvedValue(null);
  mockSettingsCommands();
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

it("configures a renamed Grok Build executable in Settings without changing its identity or arguments", async () => {
  mock.providers = [{ ...grok }];
  const user = userEvent.setup();
  render(<Settings />);
  await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
  await user.click(screen.getByRole("option", { name: "Grok Build" }));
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
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "Executable" })).toBeNull(),
  );
});

it("browses for an executable and checks the saved provider", async () => {
  mock.providers = [{ ...grok }];
  mock.open.mockResolvedValue("/Applications/Local Tools/local-grok");
  const probe = {
    status: "ready",
    message: "Connected and authenticated",
    path: "/Applications/Local Tools/local-grok",
    version: "1.0",
  };
  mockSettingsCommands(undefined, false, (command) =>
    command === "probe_provider" ? probe : undefined,
  );
  const user = userEvent.setup();
  render(<Settings />);
  await user.click(screen.getByRole("combobox", { name: "Agent connection" }));
  await user.click(screen.getByRole("option", { name: "Grok Build" }));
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
  mockSettingsCommands(undefined, false, (command, args) => {
    if (command === "save_provider") {
      const { provider } = args as { provider: ProviderDefinition };
      mock.providers = [provider, grok];
    }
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

it("shows the signed-in GitHub login and the gh hint when signed out", async () => {
  mockSettingsCommands({ connected: true, login: "octocat", hint: null });
  const { unmount } = render(<Settings />);
  expect(await screen.findByText("Signed in as octocat")).toBeTruthy();
  expect(screen.queryByText("Run gh auth login.")).toBeNull();
  unmount();
  mockSettingsCommands({
    connected: false,
    login: null,
    hint: "Install the GitHub CLI (gh), then run gh auth login.",
  });
  render(<Settings />);
  expect(
    await screen.findByText(
      "Install the GitHub CLI (gh), then run gh auth login.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/Signed in as/)).toBeNull();
});

it("saves a Linear API key outside settings and disconnects it", async () => {
  const user = userEvent.setup();
  render(<Settings />);
  const field = await screen.findByLabelText("Linear API key");
  expect((field as HTMLInputElement).type).toBe("password");
  await user.type(field, "lin_api_secretvalue");
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(
    await screen.findByRole("button", { name: "Disconnect" }),
  ).toBeTruthy();
  expect(mock.call).toHaveBeenCalledWith("save_linear_key", {
    key: "lin_api_secretvalue",
  });
  expect(
    mock.call.mock.calls.filter(([command]) => command === "save_settings"),
  ).toEqual([]);
  expect(screen.queryByDisplayValue("lin_api_secretvalue")).toBeNull();
  expect(document.body.textContent).not.toContain("lin_api_secretvalue");
  await user.click(screen.getByRole("button", { name: "Disconnect" }));
  expect(await screen.findByLabelText("Linear API key")).toHaveProperty(
    "value",
    "",
  );
  expect(mock.call).toHaveBeenCalledWith("disconnect_linear");
  expect(mock.refresh).toHaveBeenCalled();
});

it("surfaces a blank Linear key rejected by the backend", async () => {
  mockSettingsCommands(
    { connected: false, login: null, hint: "Run gh auth login." },
    false,
    (command) => {
      if (command === "save_linear_key") throw "Enter a Linear API key";
    },
  );
  const user = userEvent.setup();
  render(<Settings />);
  await user.click(await screen.findByRole("button", { name: "Save" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Enter a Linear API key",
  );
  expect(mock.call).toHaveBeenCalledWith("save_linear_key", { key: "" });
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  expect(
    mock.call.mock.calls.filter(([command]) => command === "save_settings"),
  ).toEqual([]);
});

it("reports Linear as connected from bootstrap without a key in settings", () => {
  mock.linearConnected = true;
  mock.settings = { editor: "/Applications/Zed.app", theme: "dark" };
  mockSettingsCommands(
    { connected: true, login: "octocat", hint: null },
    true,
  );
  render(<Settings />);
  expect(screen.getByRole("button", { name: "Disconnect" })).toBeTruthy();
  expect(screen.queryByLabelText("Linear API key")).toBeNull();
  expect(mock.settings).toEqual({
    editor: "/Applications/Zed.app",
    theme: "dark",
  });
});
