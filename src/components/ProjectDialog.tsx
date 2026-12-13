import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import * as Popover from "@radix-ui/react-popover";
import { motion } from "framer-motion";
import { open } from "@tauri-apps/plugin-dialog";
import { Folder, ChevronDown, Plus } from "@/lib/icons";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "./ui/dialog";
import {
  DropdownMenu,
  DropdownTrigger,
  DropdownContent,
  DropdownSearch,
  DropdownLabel,
  DropdownSeparator,
  DropdownEmpty,
} from "./ui/dropdown";
import {
  EmojiPicker,
  EmojiPickerContent,
  EmojiPickerSearch,
} from "./ui/emoji-picker";
import { MenuItem } from "./ui/menu-item";
import { InputGroup, InputField } from "./ui/input-group";
import { Button } from "./ui/button";
import { Banner, BannerDescription } from "./ui/banner";
import { ProjectIcon, resolveProjectEmoji } from "./ProjectIcon";
import { Elevated } from "@/lib/elevated";
import { popupMotionClass } from "@/lib/popup";
import { spring } from "@/lib/springs";
import { SizeProvider } from "../lib/size-context";
import type { Project } from "../lib/bindings/Project";
import type { Workspace } from "../lib/bindings/Workspace";
import { call, desktop } from "../lib/api";

const modalType = {
  "--fs-title-compact": "1rem",
  "--lh-title-compact": "1.375rem",
  "--fs-body-compact": "0.8125rem",
  "--lh-body-compact": "1.125rem",
} as CSSProperties;

export function ProjectDialog({
  project,
  workspaces,
  onClose,
  onSaved,
  modelMenu,
  startDisabled = false,
}: {
  project?: Project;
  modelMenu?: ReactNode;
  startDisabled?: boolean;
  workspaces: Workspace[];
  onClose: () => void;
  onSaved: (project: Project) => Promise<void>;
}) {
  const initialWorkspace = workspaces.find(
    (w) => w.id === project?.workspaceId,
  );
  const [name, setName] = useState(project?.name ?? "");
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [icon, setIcon] = useState(() => resolveProjectEmoji(project?.icon));
  const [path, setPath] = useState(initialWorkspace?.path ?? "");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const workspaceTrigger = useRef<HTMLButtonElement>(null);
  const emojiTrigger = useRef<HTMLButtonElement>(null);
  const nameField = useRef<HTMLDivElement>(null);
  const saving = useRef(false);
  const savedId = useRef(project?.id ?? null);
  const [error, setError] = useState("");
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const selected = workspaces.find((w) => w.path === path);
  const workspaceName =
    selected?.name ?? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const filtered = [...workspaces]
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .filter((w) =>
      `${w.name} ${w.path}`.toLowerCase().includes(query.toLowerCase().trim()),
    );
  const browse = async () => {
    if (browsing || busy) return;
    setWorkspaceOpen(false);
    setBrowsing(true);
    setError("");
    try {
      if (!desktop)
        throw new Error("Open Harbor on your Mac to choose a local folder.");
      const result = await open({
        directory: true,
        multiple: false,
        title: "Choose a workspace folder",
      });
      if (typeof result === "string") setPath(result);
    } catch (e) {
      setError(String(e));
    } finally {
      setBrowsing(false);
      requestAnimationFrame(() => workspaceTrigger.current?.focus());
    }
  };
  const save = async () => {
    if (saving.current || browsing || startDisabled || !name.trim() || !path)
      return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await call<Project>("save_project", {
        projectId: savedId.current,
        name: name.trim(),
        icon,
        workspacePath: path,
        instructions,
      });
      savedId.current = saved.id;
      await onSaved(saved);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <SizeProvider size="compact">
      <Dialog
        open
        onOpenChange={(value) => {
          if (!value && !busy && !browsing) onClose();
        }}
      >
        <DialogContent
          size="lg"
          className="max-w-[26.25rem] p-5 text-[length:var(--fs-body-compact)] leading-[var(--lh-body-compact)]"
          style={modalType}
          showCloseButton={!busy && !browsing}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            nameField.current?.querySelector("input")?.focus();
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {project ? "Edit project" : "Create project"}
              </DialogTitle>
              <DialogDescription>
                An ongoing area of work with its own orchestrator and context.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col items-center gap-3 py-3">
                <Popover.Root
                  modal
                  open={emojiOpen}
                  onOpenChange={setEmojiOpen}
                >
                  <Popover.Trigger asChild>
                    <Button
                      ref={emojiTrigger}
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-10 w-10"
                      aria-label="Choose project emoji"
                      disabled={busy}
                    >
                      <ProjectIcon project={{ icon }} size={28} />
                    </Button>
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Content
                      asChild
                      align="center"
                      sideOffset={6}
                      collisionPadding={12}
                      aria-label="Project emoji picker"
                      onCloseAutoFocus={(event) => {
                        event.preventDefault();
                        emojiTrigger.current?.focus();
                      }}
                    >
                      <motion.div
                        className={`z-50 outline-none ${popupMotionClass}`}
                        initial={{
                          opacity: 0,
                          scale: 0.96,
                          y: "var(--popup-enter-y)",
                        }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        transition={spring.fast}
                      >
                        <Elevated
                          offset={2}
                          shadowLevel={3}
                          className="overflow-hidden rounded-xl"
                        >
                          <EmojiPicker
                            className="h-[20.5rem]"
                            columns={8}
                            onEmojiSelect={({ emoji }) => {
                              setIcon(emoji);
                              setEmojiOpen(false);
                            }}
                          >
                            <EmojiPickerSearch
                              autoFocus
                              placeholder="Search emojis…"
                              aria-label="Search emojis"
                            />
                            <EmojiPickerContent />
                          </EmojiPicker>
                        </Elevated>
                      </motion.div>
                    </Popover.Content>
                  </Popover.Portal>
                </Popover.Root>
                <InputGroup
                  ref={nameField}
                  className="w-full max-w-[15rem]"
                  style={
                    {
                      "--fs-body-compact": "1.125rem",
                      "--lh-body-compact": "1.625rem",
                    } as CSSProperties
                  }
                >
                  <InputField
                    index={0}
                    label="Project name"
                    labelHidden
                    placeholder="New Project"
                    value={name}
                    onChange={setName}
                    disabled={busy}
                    autoComplete="off"
                    className="[&>div]:h-8 [&>div]:bg-transparent [&>div]:ring-0 [&_input]:text-center [&_input:focus-visible]:underline [&_input:focus-visible]:decoration-border [&_input:focus-visible]:underline-offset-8"
                  />
                </InputGroup>
              </div>
              <div className="flex flex-col gap-1 py-2">
                <div className="flex items-center justify-between gap-4">
                  <span>Workspace</span>
                  <DropdownMenu
                    size="default"
                    open={workspaceOpen}
                    onOpenChange={setWorkspaceOpen}
                  >
                    <DropdownTrigger
                      render={
                        <Button
                          title={path || undefined}
                          type="button"
                          variant="ghost"
                          ref={workspaceTrigger}
                          trailingIcon={ChevronDown}
                          disabled={busy || browsing}
                          aria-label="Choose workspace"
                        >
                          {browsing
                            ? "Choosing folder…"
                            : workspaceName || "Choose a folder"}
                        </Button>
                      }
                    />
                    <DropdownContent
                      align="end"
                      className="w-[min(30rem,calc(100vw-2rem))]"
                    >
                      <DropdownSearch
                        value={query}
                        onValueChange={setQuery}
                        placeholder="Search folders…"
                        aria-label="Search local folders"
                      />
                      <DropdownLabel>Recent workspaces</DropdownLabel>
                      {filtered.map((w, index) => (
                        <MenuItem
                          title={w.path}
                          key={w.id}
                          index={index}
                          icon={Folder}
                          label={`${w.name} — ${w.path}${w.available ? "" : " · Unavailable"}`}
                          checked={path === w.path}
                          onSelect={() => setPath(w.path)}
                        />
                      ))}
                      {!filtered.length && (
                        <DropdownEmpty>
                          {workspaces.length
                            ? "No matching folders"
                            : "No recent folders"}
                        </DropdownEmpty>
                      )}
                      <DropdownSeparator />
                      <MenuItem
                        index={filtered.length}
                        icon={Plus}
                        label="Browse folders…"
                        onSelect={() => void browse()}
                      />
                    </DropdownContent>
                  </DropdownMenu>
                </div>
              </div>
              <label className="flex flex-col gap-2">
                <span>Instructions</span>
                <textarea
                  aria-label="Project instructions"
                  className="min-h-28 resize-y rounded-lg border border-border bg-transparent px-3 py-2 text-sm outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  placeholder="What is this project about, and how should the agent help?"
                  value={instructions}
                  onChange={(event) => setInstructions(event.target.value)}
                  disabled={busy}
                />
              </label>
              {modelMenu && (
                <div className="flex items-center">{modelMenu}</div>
              )}
              {project && (
                <p className="text-muted-foreground">
                  Workspace changes apply to new chats. Existing chats keep
                  their working folder. Changing this project's workspace
                  preserves its context and requires a fresh orchestrator
                  conversation.
                </p>
              )}
              {error && (
                <Banner status="error" size="compact">
                  <BannerDescription>{error}</BannerDescription>
                </Banner>
              )}
            </div>
            <DialogFooter className="-mx-5 -mb-5 mt-4 border-t-[0.0625rem] border-border px-5 py-3">
              <Button
                type="button"
                variant="ghost"
                disabled={busy || browsing}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                loading={busy}
                disabled={
                  busy || browsing || startDisabled || !name.trim() || !path
                }
              >
                {busy
                  ? project
                    ? "Saving…"
                    : "Starting project…"
                  : project
                    ? "Save changes"
                    : "Create project"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </SizeProvider>
  );
}
