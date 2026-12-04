import { CommandExitError, Sandbox } from "@e2b/desktop";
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

// The sandbox pauses itself this long after the app last extended it, so a
// crashed or closed app never leaves a computer running.
const timeoutMs = 15 * 60_000;
const extendEveryMs = 4 * 60_000;

class E2BComputer implements ComputerHandle {
  private extendedAt = Date.now();
  private vncPassword: string | null = null;

  constructor(
    private readonly sandbox: Sandbox,
    readonly ref: ComputerSessionRef,
  ) {}

  async exec(command: string, options: ExecOptions = {}): Promise<ComputerCommandResult> {
    const cwd = options.cwd ?? workspacePath;
    if (options.background) {
      await this.sandbox.commands.run(command, { cwd, background: true, timeoutMs: 0 });
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false };
    }
    try {
      const result = await this.sandbox.commands.run(command, { cwd, timeoutMs: options.timeoutMs ?? 120_000 });
      return this.result(result.exitCode, result.stdout, result.stderr, false);
    } catch (error) {
      if (error instanceof CommandExitError) return this.result(error.exitCode, error.stdout, error.stderr, false);
      if (/timeout|deadline/i.test(errorMessage(error))) return this.result(124, "", errorMessage(error), true);
      throw error;
    }
  }

  private result(exitCode: number, out: string, err: string, timedOut: boolean): ComputerCommandResult {
    const stdout = clipOutput(out);
    const stderr = clipOutput(err);
    return { exitCode, stdout: stdout.text, stderr: stderr.text, timedOut, truncated: stdout.truncated || stderr.truncated };
  }

  async readFile(path: string): Promise<Buffer> {
    return Buffer.from(await this.sandbox.files.read(path, { format: "bytes" }));
  }

  async writeFile(path: string, data: Buffer): Promise<void> {
    await this.sandbox.files.write(path, new Uint8Array(data).buffer);
  }

  async listFiles(path: string): Promise<ComputerFileEntry[]> {
    const entries = await this.sandbox.files.list(path);
    return entries
      .map((entry) => ({
        name: entry.name,
        path: entry.path,
        directory: entry.type === "dir",
        size: "size" in entry && typeof entry.size === "number" ? entry.size : 0,
      }))
      .sort((left, right) =>
        left.directory === right.directory ? left.name.localeCompare(right.name) : left.directory ? -1 : 1,
      );
  }

  async screenshot(): Promise<Buffer> {
    return Buffer.from(await this.sandbox.screenshot("bytes"));
  }

  moveMouse(x: number, y: number) {
    return this.sandbox.moveMouse(x, y);
  }

  async click(x: number, y: number, button: MouseButton, count: number): Promise<void> {
    if (button === "left" && count === 2) return this.sandbox.doubleClick(x, y);
    for (let index = 0; index < count; index += 1) {
      if (button === "left") await this.sandbox.leftClick(x, y);
      else if (button === "right") await this.sandbox.rightClick(x, y);
      else await this.sandbox.middleClick(x, y);
    }
  }

  drag(from: [number, number], to: [number, number]) {
    return this.sandbox.drag(from, to);
  }

  async scroll(x: number, y: number, direction: "up" | "down" | "left" | "right", amount: number): Promise<void> {
    await this.sandbox.moveMouse(x, y);
    if (direction === "up" || direction === "down") return this.sandbox.scroll(direction, amount);
    for (let index = 0; index < amount; index += 1) {
      await this.sandbox.press(["shift", direction === "left" ? "scroll_up" : "scroll_down"]).catch(() => undefined);
    }
  }

  typeText(text: string) {
    return this.sandbox.write(text);
  }

  async pressKeys(keys: string[]): Promise<void> {
    for (const key of keys) {
      const parts = key.split("+").map((part) => part.trim()).filter(Boolean);
      // The SDK builds an xdotool command line from these names.
      if (!parts.length || parts.some((part) => !/^[A-Za-z0-9_]+$/.test(part))) throw new Error(`Unsupported key: ${key}`);
      await this.sandbox.press(parts.length > 1 ? parts : parts[0]!);
    }
  }

  async openUrl(url: string): Promise<void> {
    await this.sandbox.commands.run(`xdg-open ${shellQuote(url)} >/dev/null 2>&1`, {
      background: true,
      envs: { DISPLAY: this.sandbox.display },
      timeoutMs: 0,
    });
  }

  /** (Re)start the VNC stream so this app run knows its one-time password. */
  async startStream(): Promise<void> {
    await this.sandbox.stream.stop().catch(() => undefined);
    await this.sandbox.commands.run("pkill -f novnc_proxy; pkill -f websockify; true").catch(() => undefined);
    await this.sandbox.stream.start({ requireAuth: true });
    this.vncPassword = this.sandbox.stream.getAuthKey();
  }

  async desktopEndpoint(): Promise<DesktopEndpoint> {
    if (!this.vncPassword) await this.startStream();
    return { url: `wss://${this.sandbox.getHost(6080)}/websockify`, password: this.vncPassword };
  }

  async exposePort(port: number): Promise<string> {
    return `https://${this.sandbox.getHost(port)}`;
  }

  async keepAlive(): Promise<void> {
    if (Date.now() - this.extendedAt < extendEveryMs) return;
    await this.sandbox.setTimeout(timeoutMs);
    this.extendedAt = Date.now();
  }

  async stop(): Promise<void> {
    await this.sandbox.pause();
  }
}

export class E2BProvider implements SandboxProvider {
  readonly id = "e2b" as const;
  readonly capabilities: ComputerCapabilities = {
    desktop: true,
    remoteDesktop: true,
    shell: true,
    backgroundProcesses: true,
    files: true,
    persistentDisk: true,
    persistentMemory: true,
    exposePorts: true,
    region: false,
    resources: false,
    image: true,
    resolution: true,
  };

  async test(context: ProviderContext): Promise<{ ok: boolean; message: string }> {
    if (!context.apiKey) return { ok: false, message: "Enter an E2B API key." };
    try {
      await Sandbox.list({ apiKey: context.apiKey, limit: 1 }).nextItems();
      return { ok: true, message: "The E2B API key works." };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }

  async start(context: ProviderContext, ref: ComputerSessionRef | null): Promise<ComputerHandle> {
    const apiKey = context.apiKey!;
    let sandbox: Sandbox | null = null;
    if (ref?.sandboxId) {
      context.onProgress("Resuming the E2B sandbox…");
      try {
        sandbox = await Sandbox.connect(ref.sandboxId, { apiKey, timeoutMs });
      } catch (error) {
        if (!/not found|404/i.test(errorMessage(error))) throw error;
      }
    }
    if (!sandbox) {
      context.onProgress("Creating an E2B desktop sandbox…");
      const { width, height } = context.settings.resolution;
      const options = {
        apiKey,
        timeoutMs,
        resolution: [width, height] as [number, number],
        lifecycle: { onTimeout: "pause" as const },
        metadata: { coworkerInstance: context.instanceId },
      };
      const template = context.settings.image.trim();
      sandbox = template ? await Sandbox.create(template, options) : await Sandbox.create(options);
    }
    const handle = new E2BComputer(sandbox, { sandboxId: sandbox.sandboxId });
    context.onProgress("Starting the desktop stream…");
    await handle.startStream();
    return handle;
  }

  async destroy(context: ProviderContext, ref: ComputerSessionRef): Promise<void> {
    if (!ref.sandboxId) return;
    if (!context.apiKey) throw new Error("Add the E2B API key to delete this computer");
    await Sandbox.kill(ref.sandboxId, { apiKey: context.apiKey });
  }
}
