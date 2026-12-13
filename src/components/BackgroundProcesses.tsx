import { ChevronRight, CircleAlert, Folder, TerminalSquare } from "@/lib/icons";
import { rem } from "@/lib/units";
import {
  useToolProcesses,
  type ToolProcess,
} from "../hooks/use-tool-processes";
import "./background-processes.css";
export type { ToolProcess } from "../hooks/use-tool-processes";

function relativeFolder(cwd: string, sessionCwd?: string) {
  if (!sessionCwd) return null;
  const clean = cwd.replace(/\/+$/, "");
  const base = sessionCwd.replace(/\/+$/, "");
  if (!clean || clean === base) return null;
  if (clean.startsWith(`${base}/`)) return clean.slice(base.length + 1);
  const cut = clean.lastIndexOf("/");
  return cut >= 0 ? clean.slice(cut + 1) : clean;
}

function runningDuration(startedAt: number) {
  // Ignore synthetic low timestamps used in tests.
  if (!Number.isFinite(startedAt) || startedAt < 1_000_000_000) return null;
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remSeconds = seconds % 60;
  if (minutes < 60)
    return remSeconds ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

function startedClock(startedAt: number) {
  if (!Number.isFinite(startedAt) || startedAt < 1_000_000_000) return null;
  return new Date(startedAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function BackgroundProcesses({
  sessionId,
  sessionCwd,
  activeId,
  onOpen,
}: {
  sessionId: string;
  sessionCwd?: string;
  activeId: string | null;
  onOpen: (process: ToolProcess) => void;
}) {
  const { processes, unavailable, loaded } = useToolProcesses(sessionId);
  // A row is a claim that the process is running. Once that cannot be
  // checked, the last known rows are withheld rather than shown as current.
  const running = unavailable
    ? []
    : processes.filter((process) => process.exitCode === null);
  return (
    <div className="sidebar-section sidebar-processes">
      {unavailable ? (
        <div role="status" className="empty-panel" data-tone="warning">
          <span className="empty-panel-icon" aria-hidden="true">
            <CircleAlert size={rem(16)} />
          </span>
          <h3>Process status unavailable</h3>
          <p>
            Harbor could not check which processes are running. It will keep
            trying.
          </p>
        </div>
      ) : running.length ? (
        <>
          <div className="sidebar-panel-header" role="status">
            <div className="sidebar-panel-title">
              <span className="process-live-dot" aria-hidden="true" />
              <span>
                {`${running.length} ${running.length === 1 ? "process" : "processes"} running`}
              </span>
            </div>
          </div>
          <div className="sidebar-scroll sidebar-processes-list">
            <ul className="sidebar-list">
              {running.map((process) => {
                const subfolder = relativeFolder(process.cwd, sessionCwd);
                const duration = runningDuration(process.startedAt);
                const started = startedClock(process.startedAt);
                return (
                  <li key={process.id}>
                    <button
                      type="button"
                      className="sidebar-process"
                      aria-label={process.command}
                      aria-current={activeId === process.id ? "true" : undefined}
                      title={process.command}
                      onClick={() => onOpen(process)}
                    >
                      <span className="sidebar-process-icon" aria-hidden="true">
                        <TerminalSquare size={rem(14)} />
                        <span className="sidebar-process-pulse" />
                      </span>
                      <span className="sidebar-process-body">
                        <span className="sidebar-process-cmd">
                          {process.command}
                        </span>
                        <span className="sidebar-process-meta" aria-hidden="true">
                          <span className="sidebar-process-time">
                            {duration ? `Running ${duration}` : "Running"}
                          </span>
                          {started && (
                            <>
                              <span className="sidebar-process-sep">·</span>
                              <span className="sidebar-process-started">
                                started {started}
                              </span>
                            </>
                          )}
                          {subfolder && (
                            <>
                              <span className="sidebar-process-sep">·</span>
                              <span className="sidebar-process-dir">
                                <Folder size={rem(11)} />
                                {subfolder}
                              </span>
                            </>
                          )}
                        </span>
                      </span>
                      <ChevronRight
                        size={rem(14)}
                        className="sidebar-process-chevron"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </>
      ) : !loaded ? (
        <div role="status" />
      ) : (
        <div role="status" className="empty-panel">
          <span className="empty-panel-icon" aria-hidden="true">
            <TerminalSquare size={rem(16)} />
          </span>
          <h3>No background processes</h3>
          <p>Commands your agent leaves running show up here.</p>
        </div>
      )}
    </div>
  );
}
