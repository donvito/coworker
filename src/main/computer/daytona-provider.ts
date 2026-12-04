import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Daytona as DaytonaRoot, type DaytonaV2Client } from "@daytona/sdk";

type Sandbox = Awaited<ReturnType<DaytonaV2Client["get"]>>;
type Daytona = DaytonaV2Client;

/** The root client routes between API generations; this app uses the current one. */
function connect(apiKey: string): { root: DaytonaRoot; client: Daytona } {
  const root = new DaytonaRoot({ apiKey, otelEnabled: false });
  return { root, client: root.v2 };
}
import type { ComputerCapabilities, ComputerCommandResult, ComputerFileEntry } from "@shared/computer";
import {
  clipOutput,
  errorMessage,
  shellQuote,
  workspacePath,
  type ComputerHandle,
  type ComputerSessionRef,
  type DesktopEndpoint,
  type ExecOptions,
  type MouseButton,
  type ProviderContext,
  type SandboxProvider,
} from "./provider";

const desktopStreamPort = 6080;
const vncPort = 5900;
const bridgePath = "/tmp/coworker-vnc-bridge.py";

const modifiers = new Set(["ctrl", "alt", "shift", "cmd"]);
const modifierAliases: Record<string, string> = { control: "ctrl", meta: "cmd", super: "cmd", win: "cmd" };

/** Daytona desktops start only at these sizes. */
const daytonaResolutions = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];

export function nearestDaytonaResolution(wanted: { width: number; height: number }) {
  return daytonaResolutions.reduce((best, option) =>
    Math.abs(option.width - wanted.width) + Math.abs(option.height - wanted.height) <
    Math.abs(best.width - wanted.width) + Math.abs(best.height - wanted.height)
      ? option
      : best,
  );
}

class DaytonaComputer implements ComputerHandle {
  constructor(
    private readonly root: DaytonaRoot,
    private readonly sandbox: Sandbox,
    readonly ref: ComputerSessionRef,
    private readonly bridgeScript: () => Promise<Buffer>,
  ) {}

  resolution?: { width: number; height: number };

  async exec(command: string, options: ExecOptions = {}): Promise<ComputerCommandResult> {
    const cwd = options.cwd ?? workspacePath;
    if (options.background) {
      await this.sandbox.exec(`nohup bash -lc ${shellQuote(command)} >/dev/null 2>&1 &`, { cwd, timeoutSeconds: 20 });
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false };
    }
    const result = await this.sandbox.exec(command, {
      cwd,
      timeoutSeconds: Math.ceil((options.timeoutMs ?? 120_000) / 1000),
    });
    const stdout = clipOutput(result.stdout);
    const stderr = clipOutput(result.stderr);
    const timedOut = result.reason === "timed_out";
    return {
      exitCode: result.exitCode ?? (timedOut ? 124 : 1),
      stdout: stdout.text,
      stderr: stderr.text,
      timedOut,
      truncated: stdout.truncated || stderr.truncated,
    };
  }

  async readFile(path: string): Promise<Buffer> {
    return Buffer.from(await this.sandbox.fs.readBytes(path));
  }

  async writeFile(path: string, data: Buffer): Promise<void> {
    const folder = path.slice(0, path.lastIndexOf("/")) || "/";
    await this.sandbox.exec(`mkdir -p ${shellQuote(folder)}`, { timeoutSeconds: 20 });
    await this.sandbox.fs.writeBytes(path, new Uint8Array(data));
  }

  async listFiles(path: string): Promise<ComputerFileEntry[]> {
    const listing = await this.sandbox.fs.list(path);
    return listing.items
      .map((entry) => ({
        name: entry.name,
        path: entry.path || `${path.replace(/\/$/, "")}/${entry.name}`,
        directory: entry.isDir,
        size: entry.size,
      }))
      .sort((left, right) =>
        left.directory === right.directory ? left.name.localeCompare(right.name) : left.directory ? -1 : 1,
      );
  }

  async screenshot(): Promise<Buffer> {
    const shot = await this.sandbox.computerUse.screen.screenshot({ format: "png", showCursor: true });
    return Buffer.from(shot.screenshot, "base64");
  }

  async moveMouse(x: number, y: number): Promise<void> {
    await this.sandbox.computerUse.mouse.move({ x, y });
  }

  async click(x: number, y: number, button: MouseButton, count: number): Promise<void> {
    const mouse = this.sandbox.computerUse.mouse;
    if (count === 2) await mouse.click({ x, y, button, double: true });
    else for (let index = 0; index < count; index += 1) await mouse.click({ x, y, button });
  }

  async drag(from: [number, number], to: [number, number]): Promise<void> {
    await this.sandbox.computerUse.mouse.drag({ startX: from[0], startY: from[1], endX: to[0], endY: to[1] });
  }

  async scroll(x: number, y: number, direction: "up" | "down" | "left" | "right", amount: number): Promise<void> {
    if (direction === "left" || direction === "right") {
      throw new Error("Daytona computers do not support horizontal scrolling");
    }
    await this.sandbox.computerUse.mouse.scroll({ x, y, direction, amount });
  }

  async typeText(text: string): Promise<void> {
    await this.sandbox.computerUse.keyboard.type({ text });
  }

  async pressKeys(keys: string[]): Promise<void> {
    for (const chord of keys) {
      const parts = chord
        .split("+")
        .map((part) => part.trim())
        .filter(Boolean)
        .map((part) => modifierAliases[part.toLowerCase()] ?? part);
      const held = parts.slice(0, -1).map((part) => part.toLowerCase());
      if (parts.length > 1 && held.every((part) => modifiers.has(part))) {
        await this.sandbox.computerUse.keyboard.key({
          key: parts.at(-1)!,
          modifiers: held as Array<"ctrl" | "alt" | "shift" | "cmd">,
        });
      } else if (parts.length > 1) {
        await this.sandbox.computerUse.keyboard.hotkey({ keys: parts.join("+") });
      } else {
        await this.sandbox.computerUse.keyboard.key({ key: parts[0]! });
      }
    }
  }

  async openUrl(url: string): Promise<void> {
    await this.exec(
      `export DISPLAY=\${DISPLAY:-:0}; (xdg-open ${shellQuote(url)} || chromium --no-sandbox ${shellQuote(url)} || google-chrome --no-sandbox ${shellQuote(url)} || firefox ${shellQuote(url)})`,
      { background: true },
    );
  }

  /** Daytona's desktop serves raw VNC only, so a WebSocket bridge is started unless the port already answers. */
  private async ensureDesktopStream(): Promise<void> {
    const portOpen = `python3 -c 'import socket,sys; s=socket.socket(); s.settimeout(1); sys.exit(s.connect_ex(("127.0.0.1",${desktopStreamPort})))'`;
    if ((await this.sandbox.exec(portOpen, { timeoutSeconds: 15 })).exitCode === 0) return;
    await this.sandbox.fs.writeBytes(bridgePath, new Uint8Array(await this.bridgeScript()));
    await this.sandbox.exec(
      `nohup python3 ${bridgePath} ${desktopStreamPort} ${vncPort} >/dev/null 2>&1 & for i in $(seq 1 25); do ${portOpen} && exit 0; sleep 0.2; done; exit 1`,
      { timeoutSeconds: 20 },
    ).then((result) => {
      if (result.exitCode !== 0) throw new Error("The Daytona desktop stream did not start. The sandbox image needs python3.");
    });
  }

  async desktopEndpoint(): Promise<DesktopEndpoint> {
    await this.ensureDesktopStream();
    // A signed link is bound to the noVNC port and expires; the sandbox-wide preview token never leaves the SDK.
    const link = await this.sandbox.ports.signedPreviewLink(desktopStreamPort, { expiresInSeconds: 3600 });
    const url = new URL(link.url);
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    url.pathname = "/websockify";
    return { url: url.toString(), headers: { "X-Daytona-Skip-Preview-Warning": "true" }, password: null };
  }

  async exposePort(port: number): Promise<string> {
    return (await this.sandbox.ports.signedPreviewLink(port, { expiresInSeconds: 3600 })).url;
  }

  async stop(): Promise<void> {
    try {
      await this.sandbox.computerUse.stop().catch(() => undefined);
      await this.sandbox.stop({ timeoutSeconds: 120 });
    } finally {
      await this.root.close().catch(() => undefined);
    }
  }
}

function desktopNotReady(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "DesktopNotReadyError") ||
    /DESKTOP_NOT_READY|computeruse\/restart/i.test(errorMessage(error))
  );
}

const xfwmConfig = "/tmp/rlp-daemon/computeruse/config/xfce4/xfconf/xfce-perchannel-xml/xfwm4.xml";

/** After a stop and start, xfwm4's GLX compositor crashes on the virtual display, so compositing is turned off. */
async function disableCompositing(sandbox: Pick<Sandbox, "exec">): Promise<void> {
  const edit = `s/name="use_compositing" type="bool" value="true"/name="use_compositing" type="bool" value="false"/; s/name="vblank_mode" type="string" value="[^"]*"/name="vblank_mode" type="string" value="off"/`;
  await sandbox
    .exec(`[ -f ${xfwmConfig} ] && sed -i ${shellQuote(edit)} ${xfwmConfig}; true`, { timeoutSeconds: 15 })
    .catch(() => undefined);
}

/** Starts the desktop, restarting it once if its window manager misses Daytona's startup deadline. */
export async function startDesktop(
  sandbox: Pick<Sandbox, "computerUse" | "exec">,
  resolution: { width: number; height: number },
  onProgress: (message: string) => void,
): Promise<void> {
  await disableCompositing(sandbox);
  try {
    await sandbox.computerUse.start({ resolution });
    return;
  } catch (error) {
    if (!desktopNotReady(error)) {
      // A desktop that is already running keeps its size; anything else is a real failure.
      if (!/conflict|already|409/i.test(errorMessage(error))) throw error;
      return;
    }
  }
  onProgress("Restarting the desktop…");
  await sandbox.computerUse.restart({ resolution });
}

export class DaytonaProvider implements SandboxProvider {
  readonly id = "daytona" as const;

  /** `resourceDir` holds `vnc-bridge.py`. */
  constructor(private readonly resourceDir: string) {}

  readonly capabilities: ComputerCapabilities = {
    desktop: true,
    remoteDesktop: true,
    shell: true,
    backgroundProcesses: true,
    files: true,
    persistentDisk: true,
    persistentMemory: false,
    exposePorts: true,
    region: true,
    resources: true,
    image: true,
    resolution: true,
  };

  async test(context: ProviderContext): Promise<{ ok: boolean; message: string }> {
    if (!context.apiKey) return { ok: false, message: "Enter a Daytona API key." };
    const { root, client } = connect(context.apiKey);
    try {
      await client.currentApiKey();
      return { ok: true, message: "The Daytona API key works." };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    } finally {
      await root.close().catch(() => undefined);
    }
  }

  async start(context: ProviderContext, ref: ComputerSessionRef | null): Promise<ComputerHandle> {
    const { root, client } = connect(context.apiKey!);
    try {
      const { settings } = context;
      let sandbox: Sandbox | null = null;
      if (ref?.sandboxId) {
        try {
          const found = await client.get(ref.sandboxId);
          if (found.state !== "destroyed" && found.state !== "destroying") sandbox = found;
        } catch (error) {
          if (!/not found|404|gone/i.test(errorMessage(error))) throw error;
        }
      }
      if (sandbox) {
        if (sandbox.state === "paused") {
          context.onProgress("Resuming the Daytona sandbox…");
          await sandbox.resume({ timeoutSeconds: 180 });
        } else if (sandbox.state !== "started") {
          context.onProgress("Starting the Daytona sandbox…");
          await sandbox.start({ timeoutSeconds: 180 });
        }
      } else {
        context.onProgress("Creating a Daytona sandbox…");
        const base = {
          name: `coworker-computer-${context.instanceId}`,
          labels: { "coworker-instance": context.instanceId },
          ...(settings.region.trim() ? { region: settings.region.trim() } : {}),
        };
        const snapshot = settings.image.trim();
        sandbox = snapshot
          ? await client.createFromSnapshot(snapshot, base)
          : await client.create({
              ...base,
              persistent: true,
              resources: {
                ...(settings.cpus ? { cpu: settings.cpus } : {}),
                ...(settings.memoryGb ? { memory: settings.memoryGb } : {}),
                ...(settings.diskGb ? { disk: settings.diskGb } : {}),
              },
            });
      }
      if (!sandbox) throw new Error("Daytona did not return a sandbox");
      context.onProgress("Starting the desktop…");
      const resolution = nearestDaytonaResolution(settings.resolution);
      await startDesktop(sandbox, resolution, context.onProgress);
      const computer = new DaytonaComputer(root, sandbox, { sandboxId: sandbox.id }, () =>
        readFile(join(this.resourceDir, "vnc-bridge.py")),
      );
      const actual = await sandbox.computerUse.display.info().catch(() => null);
      const primary = actual?.displays?.[0];
      computer.resolution = primary?.width && primary?.height ? { width: primary.width, height: primary.height } : resolution;
      return computer;
    } catch (error) {
      await root.close().catch(() => undefined);
      throw error;
    }
  }

  async destroy(context: ProviderContext, ref: ComputerSessionRef): Promise<void> {
    if (!ref.sandboxId) return;
    if (!context.apiKey) throw new Error("Add the Daytona API key to delete this computer");
    const { root, client } = connect(context.apiKey);
    try {
      await client.delete(ref.sandboxId);
    } catch (error) {
      if (!/not found|404|gone/i.test(errorMessage(error))) throw error;
    } finally {
      await root.close().catch(() => undefined);
    }
  }
}
