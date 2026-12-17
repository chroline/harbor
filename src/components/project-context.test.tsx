// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { ProjectContext } from "./ProjectContext";

const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../lib/api", () => ({ call: mock.call }));
vi.mock("./shared", () => ({
  RichText: ({ text }: { text: string }) => (
    <div className="markdown">
      {text}
      {text === "Project brief" && (
        <>
          <a href="decisions.md">Read decisions</a>
          <a href="../secret.md">Outside link</a>
        </>
      )}
    </div>
  ),
}));

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
});

beforeEach(() => {
  vi.clearAllMocks();
  mock.call.mockImplementation(async (command: string, args: any) => {
    if (command === "project_documents") {
      return [
        "current-state.md",
        "decisions.md",
        "index.md",
        "orchestrator.md",
        "worker.md",
      ];
    }
    if (command === "read_project_document") {
      if (args.path === "index.md") return "Project brief";
      if (args.path === "decisions.md")
        return "Billing belongs to organizations. Source: user.";
      return `Contents of ${args.path}`;
    }
    return undefined;
  });
});

afterEach(cleanup);

it("orders core documents before role instructions, previews docs, and opens them in the editor", async () => {
  render(<ProjectContext projectId="billing" projectName="Billing" />);
  await screen.findByText("Project brief");

  const nav = screen.getByRole("navigation", { name: "Context documents" });
  const rows = within(nav)
    .getAllByRole("button")
    .filter((button) => button.classList.contains("fluid-action-row"));
  expect(rows.map((row) => row.textContent)).toEqual([
    "Overviewindex.md",
    "Current statecurrent-state.md",
    "Decisionsdecisions.md",
    "Orchestratororchestrator.md",
    "Workerworker.md",
  ]);
  expect(rows[0].getAttribute("aria-current")).toBe("true");

  fireEvent.click(rows[2]);
  await screen.findByText("Billing belongs to organizations. Source: user.");
  expect(rows[2].getAttribute("aria-current")).toBe("true");

  fireEvent.click(
    screen.getByRole("button", { name: "Open context document in editor" }),
  );
  expect(mock.call).toHaveBeenCalledWith("open_project_document", {
    projectId: "billing",
    sessionId: undefined,
    path: "decisions.md",
  });
});

it("keeps historical context scoped to its original orchestrator", async () => {
  render(<ProjectContext projectId="billing" sessionId="old-chat" />);
  await screen.findByText("Project brief");
  expect(mock.call).toHaveBeenCalledWith("read_project_document", {
    projectId: "billing",
    sessionId: "old-chat",
    path: "index.md",
  });
});

it("shows filesystem errors and supports explicit initialization/retry", async () => {
  mock.call.mockRejectedValueOnce(new Error("Folder is missing"));
  render(<ProjectContext projectId="billing" />);
  await screen.findByText(/Folder is missing/);

  fireEvent.click(
    screen.getByRole("button", { name: "Initialize or retry context" }),
  );
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("initialize_project_context", {
      projectId: "billing",
    }),
  );
  await screen.findByText("Project brief");
});

it("follows relative document links inside the panel and supports back navigation", async () => {
  render(<ProjectContext projectId="billing" />);
  fireEvent.click(await screen.findByRole("link", { name: "Read decisions" }));
  await screen.findByText("Billing belongs to organizations. Source: user.");

  const back = screen.getByRole("button", { name: "Back to Overview" });
  fireEvent.click(back);
  await screen.findByText("Project brief");
  expect(screen.queryByRole("button", { name: "Back to Overview" })).toBeNull();
});

it("shows a dismissible error banner for links outside the project", async () => {
  render(<ProjectContext projectId="billing" />);
  fireEvent.click(await screen.findByRole("link", { name: "Outside link" }));
  await screen.findByText(
    /This link does not reference a document in this project/,
  );
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(
    screen.queryByText(
      /This link does not reference a document in this project/,
    ),
  ).toBeNull();
});

it("can collapse and restore the document list", async () => {
  render(<ProjectContext projectId="billing" />);
  await screen.findByText("Project brief");

  fireEvent.click(screen.getByRole("button", { name: "Hide document list" }));
  expect(
    screen.queryByRole("navigation", { name: "Context documents" }),
  ).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Show document list" }));
  expect(
    screen.getByRole("navigation", { name: "Context documents" }),
  ).toBeTruthy();
});

it("offers filtering when a project has more than six documents", async () => {
  mock.call.mockImplementation(async (command: string, args: any) => {
    if (command === "project_documents") {
      return [
        "index.md",
        "current-state.md",
        "decisions.md",
        "notes/api.md",
        "notes/billing.md",
        "orchestrator.md",
        "worker.md",
      ];
    }
    if (command === "read_project_document") return `Doc ${args.path}`;
    return undefined;
  });

  render(<ProjectContext projectId="billing" />);
  await screen.findByText("Doc index.md");

  const filter = screen.getByRole("searchbox", {
    name: "Filter context documents",
  });
  fireEvent.change(filter, { target: { value: "api" } });
  const nav = screen.getByRole("navigation", { name: "Context documents" });
  const rows = within(nav)
    .getAllByRole("button")
    .filter((button) => button.classList.contains("fluid-action-row"));
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toBe("api.mdnotes");
});
