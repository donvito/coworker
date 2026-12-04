import type {
  ComputerCapabilities,
  ComputerCommandResult,
  ComputerFileEntry,
  ComputerProviderId,
  ComputerSettings,
  ComputerTestResult,
} from "@shared/computer";

export type MouseButton = "left" | "middle" | "right";

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Start the command and return without waiting for it to finish. */
  background?: boolean;
}

/** Where the provider serves the desktop's VNC-over-WebSocket stream. */
export interface DesktopEndpoint {
  url: string;
  headers?: Record<string, string>;
  password: string | null;
}

/** Serializable reference that lets a later app run find the same computer again. */
export type ComputerSessionRef = Record<string, string>;

export interface ProviderContext {
  /** Stable id of this app instance; providers use it to name the computer. */
  instanceId: string;
  settings: ComputerSettings;
  apiKey: string | null;
  onProgress(message: string): void;
}

/** A running computer. Every method may throw when the computer is unreachable. */
export interface ComputerHandle {
  readonly ref: ComputerSessionRef;
  /** Actual screen size when the provider could not honor the requested one. */
  readonly resolution?: { width: number; height: number };
  exec(command: string, options?: ExecOptions): Promise<ComputerCommandResult>;
  readFile(path: string): Promise<Buffer>;
  writeFile(path: string, data: Buffer): Promise<void>;
  listFiles(path: string): Promise<ComputerFileEntry[]>;
  screenshot(): Promise<Buffer>;
  moveMouse(x: number, y: number): Promise<void>;
  click(x: number, y: number, button: MouseButton, count: number): Promise<void>;
  drag(from: [number, number], to: [number, number]): Promise<void>;
  scroll(x: number, y: number, direction: "up" | "down" | "left" | "right", amount: number): Promise<void>;
  typeText(text: string): Promise<void>;
  pressKeys(keys: string[]): Promise<void>;
  openUrl(url: string): Promise<void>;
  desktopEndpoint(): Promise<DesktopEndpoint>;
  /** Public or local address of a port inside the computer, when supported. */
  exposePort?(port: number): Promise<string>;
  /** Called about twice a minute while the computer is in use, to extend provider timeouts. */
  keepAlive?(): Promise<void>;
  /** Stop the computer but keep it so `start` can bring it back. */
  stop(): Promise<void>;
}

export interface SandboxProvider {
  readonly id: ComputerProviderId;
  readonly capabilities: ComputerCapabilities;
  /** Validate credentials and provider availability without creating a computer. */
  test(context: ProviderContext): Promise<ComputerTestResult>;
  /** Start the computer `ref` points to, or create one when `ref` is null or no longer exists. */
  start(context: ProviderContext, ref: ComputerSessionRef | null): Promise<ComputerHandle>;
  /** Permanently delete the computer and its storage. */
  destroy(context: ProviderContext, ref: ComputerSessionRef): Promise<void>;
}

export const workspacePath = "/workspace";
export const maximumCommandOutput = 60_000;

export function clipOutput(value: string): { text: string; truncated: boolean } {
  if (value.length <= maximumCommandOutput) return { text: value, truncated: false };
  const half = maximumCommandOutput / 2;
  return {
    text: `${value.slice(0, half)}\n… [${value.length - maximumCommandOutput} characters omitted] …\n${value.slice(-half)}`,
    truncated: true,
  };
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
