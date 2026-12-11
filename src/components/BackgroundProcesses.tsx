import { CircleAlert, TerminalSquare } from "@/lib/icons";
import { rem } from "@/lib/units";
import {
  useToolProcesses,
  type ToolProcess,
} from "../hooks/use-tool-processes";
import "./background-processes.css";
export type { ToolProcess } from "../hooks/use-tool-processes";

export function BackgroundProcesses({
  sessionId,
  activeId,
  onOpen,
}: {
  sessionId: string;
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
    <div className="sidebar-section">
      <div role="status">
        {unavailable ? (
          <div className="empty-panel" data-tone="warning">
            <h3>
              <CircleAlert size={rem(14)} aria-hidden="true" />
              Process status unavailable
            </h3>
            <p>Harbor could not check which processes are running. It will keep trying.</p>
          </div>
        ) : running.length ? (
          <p className="sidebar-note">
            {`${running.length} ${running.length === 1 ? "process" : "processes"} running`}
          </p>
        ) : !loaded ? null : (
          <div className="empty-panel">
            <h3>No background processes</h3>
            <p>Commands your agent leaves running show up here.</p>
          </div>
        )}
      </div>
      {running.length > 0 && (
        <ul className="sidebar-list">
          {running.map((process) => (
            <li key={process.id}>
              <button
                type="button"
                className="sidebar-process"
                aria-current={activeId === process.id ? "true" : undefined}
                title={process.command}
                onClick={() => onOpen(process)}
              >
                <TerminalSquare size={rem(14)} aria-hidden="true" />
                <span>{process.command}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
