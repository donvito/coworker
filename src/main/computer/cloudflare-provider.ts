import type { ComputerCapabilities, ComputerCommandResult } from "@shared/computer";
import {
  clipOutput,
  errorMessage,
  workspacePath,
  type ComputerHandle,
  type ComputerSessionRef,
  type DesktopEndpoint,
  type ExecOptions,
  type ProviderContext,
  type SandboxProvider,
} from "./provider";
import { listFilesWithShell, X11Driver } from "./x11-driver";

/** Client for the bridge Worker the user deploys in their own Cloudflare account. */
class Bridge {
  private readonly base: string;

  constructor(
    url: string,
    private readonly token: string,
    private readonly instanceId: string,
  ) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error("Enter the bridge Worker URL in Settings → Computer");
    }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    // The bridge token and the desktop stream must not cross the network unencrypted.
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && local)) {
      throw new Error("The bridge Worker URL must start with https:// (http:// is allowed only for localhost)");
    }
    this.base = url.replace(/\/+$/, "");
  }

  get headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.token}`, "X-Coworker-Instance": this.instanceId };
  }

  desktopUrl(): string {
    return `${this.base.replace(/^http/, "ws")}/desktop`;
  }

  async request(path: string, init: RequestInit = {}, timeoutMs = 60_000): Promise<Response> {
    const response = await fetch(`${this.base}${path}`, {
      ...init,
      headers: { ...this.headers, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let message = text.slice(0, 300);
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? message;
      } catch {
        // Not JSON; use the raw text.
      }
      if (response.status === 401) message = "The bridge rejected the token";
      throw new Error(message || `The bridge answered ${response.status}`);
    }
    return response;
  }

  async json<T>(path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    const response = await this.request(
      path,
      body === undefined
        ? {}
        : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } },
      timeoutMs,
    );
    return (await response.json()) as T;
  }
}

class CloudflareComputer implements ComputerHandle {
  private readonly x11 = new X11Driver((command, options) => this.exec(command, options));

  constructor(
    private readonly bridge: Bridge,
    readonly ref: ComputerSessionRef,
  ) {}

  async exec(command: string, options: ExecOptions = {}): Promise<ComputerCommandResult> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const result = await this.bridge.json<Omit<ComputerCommandResult, "truncated">>(
      "/agent/exec",
      { command, cwd: options.cwd ?? workspacePath, timeoutMs, background: options.background === true },
      timeoutMs + 20_000,
    );
    const stdout = clipOutput(result.stdout);
    const stderr = clipOutput(result.stderr);
    return { ...result, stdout: stdout.text, stderr: stderr.text, truncated: stdout.truncated || stderr.truncated };
  }

  async readFile(path: string): Promise<Buffer> {
    const response = await this.bridge.request(`/agent/file?path=${encodeURIComponent(path)}`, {}, 120_000);
    return Buffer.from(await response.arrayBuffer());
  }

  async writeFile(path: string, data: Buffer): Promise<void> {
    await this.bridge.request(
      `/agent/file?path=${encodeURIComponent(path)}`,
      { method: "PUT", body: new Uint8Array(data) },
      120_000,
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
    return { url: this.bridge.desktopUrl(), headers: this.bridge.headers, password: null };
  }

  async keepAlive(): Promise<void> {
    await this.bridge.json("/agent/health");
  }

  async stop(): Promise<void> {
    await this.bridge.json("/stop", {}, 300_000);
  }
}

export class CloudflareProvider implements SandboxProvider {
  readonly id = "cloudflare" as const;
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
    resources: false,
    image: false,
    resolution: true,
  };

  private bridge(context: ProviderContext): Bridge {
    if (!context.apiKey) throw new Error("Enter the bridge token in Settings → Computer");
    return new Bridge(context.settings.bridgeUrl, context.apiKey, context.instanceId);
  }

  async test(context: ProviderContext): Promise<{ ok: boolean; message: string }> {
    try {
      const health = await this.bridge(context).json<{ ok?: boolean; running?: boolean }>("/health", undefined, 20_000);
      if (!health.ok) return { ok: false, message: "This URL is not a Coworker computer bridge." };
      return { ok: true, message: `The bridge works. The computer is ${health.running ? "running" : "stopped"}.` };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }

  async start(context: ProviderContext): Promise<ComputerHandle> {
    const bridge = this.bridge(context);
    context.onProgress("Starting the Cloudflare sandbox…");
    const { width, height } = context.settings.resolution;
    await bridge.json("/start", { resolution: `${width}x${height}` }, 180_000);
    return new CloudflareComputer(bridge, { bridgeUrl: context.settings.bridgeUrl, instance: context.instanceId });
  }

  async destroy(context: ProviderContext, ref: ComputerSessionRef): Promise<void> {
    if (!context.apiKey) throw new Error("Enter the bridge token in Settings → Computer");
    const saved = (ref.bridgeUrl ?? "").replace(/\/+$/, "");
    // The stored token belongs to the bridge in Settings; it is never sent to a different one.
    if (saved && saved !== context.settings.bridgeUrl.replace(/\/+$/, "")) {
      throw new Error(`This computer lives on ${saved}. Set that bridge URL and its token in Settings → Computer to delete it.`);
    }
    await this.bridge(context).json("/destroy", {}, 120_000);
  }
}
