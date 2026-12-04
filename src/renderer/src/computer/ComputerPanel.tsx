import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  computerProviderLabels,
  type ComputerFileEntry,
  type ComputerState,
  type ComputerStatus,
} from "@shared/computer";
import { Icon } from "../components/Icon";
import { ComputerDesktop } from "./ComputerDesktop";
import { errorText, useComputerState } from "./use-computer";

const statusLabels: Record<ComputerStatus, string> = {
  disabled: "Disabled",
  not_created: "Not created",
  stopped: "Stopped",
  starting: "Starting",
  running: "Running",
  stopping: "Stopping",
  error: "Error",
};

interface TerminalEntry {
  id: number;
  command: string;
  output: string;
  exitCode: number | null;
}

function controlText(state: ComputerState, nameOf: (id: string) => string): string {
  if (state.control === "user") {
    return state.queuedCoworkerIds.length > 0
      ? `You are in control. ${nameOf(state.queuedCoworkerIds[0]!)} is waiting.`
      : "You are in control.";
  }
  if (state.control === "agent" && state.activeCoworkerId) {
    const waiting = state.queuedCoworkerIds.length;
    return `${nameOf(state.activeCoworkerId)} is using the computer${waiting > 0 ? ` (${waiting} waiting)` : ""}.`;
  }
  return "No one is using the computer.";
}

function ComputerTerminal() {
  const [entries, setEntries] = useState<TerminalEntry[]>([]);
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const nextId = useRef(1);

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries]);

  async function run(event: FormEvent) {
    event.preventDefault();
    const text = command.trim();
    if (!text || busy) return;
    const id = nextId.current++;
    setCommand("");
    setBusy(true);
    setEntries((current) => [...current.slice(-49), { id, command: text, output: "", exitCode: null }]);
    let output: string;
    let exitCode: number;
    try {
      const result = await window.coworker.computer.execute(text);
      output = [result.stdout, result.stderr].filter(Boolean).join("\n").trimEnd();
      if (result.timedOut) output += "\n(timed out)";
      exitCode = result.exitCode;
    } catch (error) {
      output = errorText(error);
      exitCode = 1;
    }
    setEntries((current) =>
      current.map((entry) => (entry.id === id ? { ...entry, output, exitCode } : entry)),
    );
    setBusy(false);
  }

  return (
    <div className="computer-terminal">
      <div aria-live="polite" className="computer-terminal-log" ref={log}>
        {entries.length === 0 ? (
          <p className="computer-muted">Commands run in /workspace on the shared computer.</p>
        ) : (
          entries.map((entry) => (
            <div key={entry.id}>
              <pre className="computer-terminal-command">$ {entry.command}</pre>
              {entry.exitCode === null ? (
                <pre className="computer-muted">Running…</pre>
              ) : (
                <pre className={entry.exitCode === 0 ? "" : "failed"}>
                  {entry.output || (entry.exitCode === 0 ? "" : `exit ${entry.exitCode}`)}
                </pre>
              )}
            </div>
          ))
        )}
      </div>
      <form onSubmit={(event) => void run(event)}>
        <span aria-hidden="true">$</span>
        <input
          aria-label="Command"
          autoCapitalize="off"
          autoComplete="off"
          disabled={busy}
          onChange={(event) => setCommand(event.target.value)}
          placeholder="Run a command"
          spellCheck={false}
          value={command}
        />
        <button className="secondary-button computer-btn" disabled={busy || !command.trim()} type="submit">
          Run
        </button>
      </form>
    </div>
  );
}

function ComputerFiles({ root }: { root: string }) {
  const [path, setPath] = useState(root);
  const [entries, setEntries] = useState<ComputerFileEntry[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async (target: string) => {
    try {
      setEntries(await window.coworker.computer.listFiles(target));
      setPath(target);
      setMessage(null);
    } catch (error) {
      setMessage(errorText(error));
    }
  }, []);

  useEffect(() => {
    void load(root);
  }, [load, root]);

  async function upload() {
    try {
      const names = await window.coworker.computer.upload();
      if (names.length > 0) {
        setMessage(`Uploaded ${names.join(", ")} to ${root}`);
        await load(path);
      }
    } catch (error) {
      setMessage(errorText(error));
    }
  }

  async function download(entry: ComputerFileEntry) {
    try {
      if (await window.coworker.computer.download(entry.path)) setMessage(`Saved ${entry.name}`);
    } catch (error) {
      setMessage(errorText(error));
    }
  }

  const parent = path === "/" ? null : path.slice(0, path.lastIndexOf("/")) || "/";

  return (
    <div className="computer-files">
      <div className="computer-files-bar">
        <code title={path}>{path}</code>
        <button className="secondary-button computer-btn" onClick={() => void load(path)} type="button">
          Refresh
        </button>
        <button className="secondary-button computer-btn" onClick={() => void upload()} type="button">
          Upload
        </button>
      </div>
      {message ? <p className="computer-muted">{message}</p> : null}
      <ul>
        {parent ? (
          <li>
            <button onClick={() => void load(parent)} type="button">
              <Icon name="folder" />
              <span>..</span>
            </button>
          </li>
        ) : null}
        {(entries ?? []).map((entry) => (
          <li key={entry.path}>
            <button
              onClick={() => void (entry.directory ? load(entry.path) : download(entry))}
              title={entry.directory ? "Open folder" : "Download"}
              type="button"
            >
              <Icon name={entry.directory ? "folder" : "file"} />
              <span>{entry.name}</span>
              {entry.directory ? null : <Icon name="download" />}
            </button>
          </li>
        ))}
        {entries?.length === 0 ? <li className="computer-muted">This folder is empty.</li> : null}
      </ul>
    </div>
  );
}

export function ComputerPanel({
  coworkerNames,
  onOpenSettings,
}: {
  coworkerNames: Record<string, string>;
  onOpenSettings?: () => void;
}) {
  const state = useComputerState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reconnectKey, setReconnectKey] = useState(0);
  const [tool, setTool] = useState<"none" | "terminal" | "files">("none");
  const [fullscreen, setFullscreen] = useState(false);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === stage.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  if (!state) return <section className="computer-panel" />;

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };
  const api = window.coworker.computer;
  const nameOf = (id: string) => coworkerNames[id] ?? "A coworker";
  const running = state.status === "running";
  const changing = state.status === "starting" || state.status === "stopping";
  const userControl = state.control === "user";

  return (
    <section
      aria-labelledby="conversation-computer-tab"
      className="computer-panel"
      id="conversation-computer-panel"
      role="tabpanel"
    >
      <header className="computer-panel-head">
        <span>
          <strong>Shared computer</strong>
          <small>
            <i className={`computer-dot ${state.status}`} />
            {statusLabels[state.status]} · {computerProviderLabels[state.provider]}
          </small>
        </span>
        <div className="computer-panel-actions">
          {running ? (
            <>
              <button className="secondary-button computer-btn" disabled={busy} onClick={() => void act(api.restart)} type="button">
                Restart
              </button>
              <button className="secondary-button computer-btn" disabled={busy} onClick={() => void act(api.stop)} type="button">
                Stop
              </button>
            </>
          ) : state.status === "disabled" ? null : (
            <button
              className="primary-button computer-btn"
              disabled={busy || changing}
              onClick={() => void act(api.start)}
              type="button"
            >
              {changing ? statusLabels[state.status] + "…" : "Start"}
            </button>
          )}
        </div>
      </header>

      {error ? <p className="computer-error" role="alert">{error}</p> : null}

      {state.status === "disabled" ? (
        <div className="computer-empty">
          <Icon name="monitor" />
          <strong>The computer is turned off</strong>
          <p>
            One sandboxed Linux desktop shared by all coworkers. Turn it on and choose a provider
            in Settings.
          </p>
          {onOpenSettings ? (
            <button className="secondary-button computer-btn" onClick={onOpenSettings} type="button">
              Open computer settings
            </button>
          ) : null}
        </div>
      ) : !running ? (
        <div className="computer-empty">
          <Icon name="monitor" />
          <strong>{changing ? `${statusLabels[state.status]}…` : "The computer is not running"}</strong>
          <p>
            {state.detail ??
              (state.status === "stopped"
                ? "Start it to continue where the coworkers left off."
                : "Start it to create the shared desktop.")}
          </p>
        </div>
      ) : (
        <>
          <div className={`computer-control ${state.control}`}>
            <span>{controlText(state, nameOf)}</span>
            {userControl ? (
              <button className="primary-button computer-btn" onClick={() => void act(api.releaseControl)} type="button">
                Return control
              </button>
            ) : (
              <button className="secondary-button computer-btn" onClick={() => void act(api.takeControl)} type="button">
                Take control
              </button>
            )}
          </div>
          <div className="computer-stage" ref={stage}>
            <ComputerDesktop interactive={userControl} reconnectKey={reconnectKey} />
            {fullscreen ? (
              <div className="computer-stage-bar">
                <span>{controlText(state, nameOf)}</span>
                <button
                  className="secondary-button computer-btn"
                  onClick={() => void act(userControl ? api.releaseControl : api.takeControl)}
                  type="button"
                >
                  {userControl ? "Return control" : "Take control"}
                </button>
                <button className="secondary-button computer-btn" onClick={() => void document.exitFullscreen()} type="button">
                  Exit full screen
                </button>
              </div>
            ) : null}
          </div>
          <div className="computer-toolbar">
            <button className="secondary-button computer-btn" onClick={() => setReconnectKey((key) => key + 1)} type="button">
              Reconnect
            </button>
            <button className="secondary-button computer-btn" onClick={() => void stage.current?.requestFullscreen()} type="button">
              Full screen
            </button>
            <button
              aria-pressed={tool === "terminal"}
              className={`secondary-button computer-btn ${tool === "terminal" ? "active" : ""}`}
              onClick={() => setTool(tool === "terminal" ? "none" : "terminal")}
              type="button"
            >
              Terminal
            </button>
            <button
              aria-pressed={tool === "files"}
              className={`secondary-button computer-btn ${tool === "files" ? "active" : ""}`}
              onClick={() => setTool(tool === "files" ? "none" : "files")}
              type="button"
            >
              Files
            </button>
          </div>
          {tool === "terminal" ? <ComputerTerminal /> : null}
          {tool === "files" ? <ComputerFiles root={state.workspacePath} /> : null}
        </>
      )}
    </section>
  );
}
