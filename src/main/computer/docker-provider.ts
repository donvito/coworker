import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { posix } from "node:path";
import type { ComputerCapabilities, ComputerCommandResult } from "@shared/computer";
import {
  clipOutput,
  shellQuote,
  workspacePath,
  type ComputerHandle,
  type ComputerSessionRef,
  type DesktopEndpoint,
  type ExecOptions,
  type ProviderContext,
  type SandboxProvider,
} from "./provider";
import { listFilesWithShell, X11Driver } from "./x11-driver";

export const dockerImageTag = "coworker-computer:1";
const containerUser = "coworker";
const maximumFileBytes = 200 * 1024 * 1024;

interface DockerRun {
  code: number;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
}

function dockerBinary(): string {
  if (process.env.COWORKER_DOCKER_PATH) return process.env.COWORKER_DOCKER_PATH;
  // Desktop apps on macOS start without the shell's PATH.
  const candidates = [
    "/usr/local/bin/docker",
    "/opt/homebrew/bin/docker",
    "/Applications/Docker.app/Contents/Resources/bin/docker",
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? "docker";
}

function docker(
  args: string[],
  options: { input?: Buffer; timeoutMs?: number; onLine?: (line: string) => void } = {},
): Promise<DockerRun> {
  return new Promise((resolve, reject) => {
    const child = spawn(dockerBinary(), args, { windowsHide: true });
    const stdout: Buffer[] = [];
    let stdoutBytes = 0;
    let stderr = "";
    let timedOut = false;
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, options.timeoutMs)
      : null;
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= maximumFileBytes) stdout.push(chunk);
      options.onLine?.(chunk.toString("utf8").trim().split("\n").at(-1) ?? "");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 200_000) stderr += chunk.toString("utf8");
      options.onLine?.(chunk.toString("utf8").trim().split("\n").at(-1) ?? "");
    });
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? new Error("Docker was not found. Install Docker Desktop or Docker Engine and start it.")
          : error,
      );
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (stdoutBytes > maximumFileBytes) {
        reject(new Error("The output exceeded the 200 MB limit"));
        return;
      }
      resolve({ code: code ?? 1, stdout: Buffer.concat(stdout), stderr, timedOut });
    });
    // Docker may close its input early (for example when a write is refused); the exit code reports it.
    child.stdin.on("error", () => undefined);
    if (options.input) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

async function dockerOk(args: string[], options?: Parameters<typeof docker>[1]): Promise<string> {
  const result = await docker(args, options);
  if (result.code !== 0) {
    const message = result.stderr.trim() || result.stdout.toString("utf8").trim();
    throw new Error(
      /cannot connect to the docker daemon|docker daemon is not running|error during connect/i.test(message)
        ? "Docker is installed but not running. Start Docker and try again."
        : message || `docker ${args[0]} failed`,
    );
  }
  return result.stdout.toString("utf8").trim();
}

class DockerComputer implements ComputerHandle {
  private readonly x11 = new X11Driver((command, options) => this.exec(command, options));

  constructor(
    readonly ref: ComputerSessionRef,
    private readonly hostPort: number,
  ) {}

  private get container(): string {
    return this.ref.container!;
  }

  async exec(command: string, options: ExecOptions = {}): Promise<ComputerCommandResult> {
    const cwd = options.cwd ?? workspacePath;
    const base = ["exec", "-u", containerUser, "-w", cwd];
    if (options.background) {
      await dockerOk([
        ...base,
        "-d",
        this.container,
        "bash",
        "-lc",
        `nohup bash -lc ${shellQuote(command)} >/dev/null 2>&1 &`,
      ]);
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false };
    }
    const seconds = Math.ceil((options.timeoutMs ?? 120_000) / 1000);
    const result = await docker(
      [...base, this.container, "timeout", "-k", "5", String(seconds), "bash", "-lc", command],
      { timeoutMs: seconds * 1000 + 15_000 },
    );
    const stdout = clipOutput(result.stdout.toString("utf8"));
    const stderr = clipOutput(result.stderr);
    return {
      exitCode: result.code,
      stdout: stdout.text,
      stderr: stderr.text,
      timedOut: result.timedOut || result.code === 124,
      truncated: stdout.truncated || stderr.truncated,
    };
  }

  async readFile(path: string): Promise<Buffer> {
    const result = await docker(["exec", "-u", containerUser, this.container, "cat", "--", path], {
      timeoutMs: 120_000,
    });
    if (result.code !== 0) throw new Error(result.stderr.trim() || `Cannot read ${path}`);
    return result.stdout;
  }

  async writeFile(path: string, data: Buffer): Promise<void> {
    await dockerOk(
      [
        "exec",
        "-i",
        "-u",
        containerUser,
        this.container,
        "sh",
        "-c",
        `mkdir -p ${shellQuote(posix.dirname(path))} && cat > ${shellQuote(path)}`,
      ],
      { input: data, timeoutMs: 120_000 },
    );
  }

  listFiles(path: string) {
    return listFilesWithShell((command, options) => this.exec(command, options), path);
  }

  async screenshot(): Promise<Buffer> {
    return this.x11.screenshot((path) => this.readFile(path));
  }

  moveMouse(x: number, y: number) {
    return this.x11.moveMouse(x, y);
  }
  click(...args: Parameters<X11Driver["click"]>) {
    return this.x11.click(...args);
  }
  drag(...args: Parameters<X11Driver["drag"]>) {
    return this.x11.drag(...args);
  }
  scroll(...args: Parameters<X11Driver["scroll"]>) {
    return this.x11.scroll(...args);
  }
  typeText(text: string) {
    return this.x11.typeText(text);
  }
  pressKeys(keys: string[]) {
    return this.x11.pressKeys(keys);
  }
  openUrl(url: string) {
    return this.x11.openUrl(url);
  }

  async desktopEndpoint(): Promise<DesktopEndpoint> {
    return { url: `ws://127.0.0.1:${this.hostPort}/websockify`, password: this.ref.vncPassword ?? null };
  }

  async stop(): Promise<void> {
    await dockerOk(["stop", "-t", "5", this.container], { timeoutMs: 60_000 });
  }
}

export class DockerProvider implements SandboxProvider {
  readonly id = "docker" as const;
  readonly capabilities: ComputerCapabilities = {
    desktop: true,
    remoteDesktop: true,
    shell: true,
    backgroundProcesses: true,
    files: true,
    persistentDisk: true,
    persistentMemory: false,
    exposePorts: false,
    region: false,
    resources: true,
    image: true,
    resolution: true,
  };

  /** `buildContext` is the folder holding the bundled Dockerfile. */
  constructor(private readonly buildContext: string) {}

  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      const version = await dockerOk(["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000 });
      return { ok: true, message: `Docker ${version} is running.` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  private async ensureImage(context: ProviderContext): Promise<string> {
    const custom = context.settings.image.trim();
    if (custom) {
      if ((await docker(["image", "inspect", custom])).code !== 0) {
        context.onProgress(`Pulling ${custom}…`);
        await dockerOk(["pull", custom], { onLine: (line) => line && context.onProgress(line.slice(0, 120)) });
      }
      return custom;
    }
    if ((await docker(["image", "inspect", dockerImageTag])).code !== 0) {
      context.onProgress("Building the desktop image. The first start takes a few minutes…");
      await dockerOk(["build", "-t", dockerImageTag, this.buildContext], {
        onLine: (line) => line && context.onProgress(line.slice(0, 120)),
      });
    }
    return dockerImageTag;
  }

  private async hostPort(container: string): Promise<number> {
    const output = await dockerOk(["port", container, "6080/tcp"]);
    const port = Number(output.split("\n")[0]?.split(":").at(-1));
    if (!Number.isInteger(port)) throw new Error("The desktop port is not published");
    return port;
  }

  private async waitForDesktop(handle: DockerComputer): Promise<void> {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const result = await handle.exec(
        "DISPLAY=:0 xdpyinfo >/dev/null 2>&1 && (echo > /dev/tcp/127.0.0.1/6080) 2>/dev/null",
        { timeoutMs: 5_000 },
      );
      if (result.exitCode === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("The desktop did not start in time");
  }

  async start(context: ProviderContext, ref: ComputerSessionRef | null): Promise<ComputerHandle> {
    await dockerOk(["version", "--format", "{{.Server.Version}}"], { timeoutMs: 15_000 });
    let current = ref;
    if (current?.container) {
      const state = await docker(["inspect", "--format", "{{.State.Running}}", current.container]);
      if (state.code !== 0) current = null;
      else if (state.stdout.toString("utf8").trim() !== "true") {
        context.onProgress("Starting the container…");
        await dockerOk(["start", current.container], { timeoutMs: 60_000 });
      }
    }
    if (!current?.container) {
      const image = await this.ensureImage(context);
      const container = `coworker-computer-${context.instanceId}`;
      const vncPassword = randomBytes(6).toString("base64url").slice(0, 8);
      const { width, height } = context.settings.resolution;
      // A leftover container with this name belongs to a session record that was lost.
      await docker(["rm", "-f", container]);
      context.onProgress("Creating the container…");
      const args = [
        "run",
        "-d",
        "--name",
        container,
        "--hostname",
        "coworker",
        "--label",
        "com.localcoworker.computer=1",
        "--shm-size",
        "1g",
        "-p",
        "127.0.0.1::6080",
        "-v",
        `${container}-workspace:${workspacePath}`,
        "-e",
        `RESOLUTION=${width}x${height}`,
        "-e",
        `VNC_PASSWORD=${vncPassword}`,
      ];
      if (context.settings.cpus) args.push("--cpus", String(context.settings.cpus));
      if (context.settings.memoryGb) args.push("--memory", `${context.settings.memoryGb}g`);
      await dockerOk([...args, image], { timeoutMs: 120_000 });
      current = { container, vncPassword };
    }
    const handle = new DockerComputer(current, await this.hostPort(current.container!));
    context.onProgress("Waiting for the desktop…");
    await this.waitForDesktop(handle);
    return handle;
  }

  async destroy(_context: ProviderContext, ref: ComputerSessionRef): Promise<void> {
    if (!ref.container) return;
    await dockerOk(["rm", "-f", ref.container], { timeoutMs: 60_000 });
    await dockerOk(["volume", "rm", "-f", `${ref.container}-workspace`], { timeoutMs: 60_000 });
  }
}
