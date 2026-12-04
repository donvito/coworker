export const computerProviderIds = ["docker", "e2b", "daytona", "cloudflare"] as const;
export type ComputerProviderId = (typeof computerProviderIds)[number];

/** Providers shown in Settings but not selectable yet. */
export const comingSoonComputerProviders: ReadonlySet<ComputerProviderId> = new Set(["cloudflare"]);

export function computerProviderAvailable(provider: ComputerProviderId): boolean {
  return !comingSoonComputerProviders.has(provider);
}

export const computerProviderLabels: Record<ComputerProviderId, string> = {
  docker: "Docker (local)",
  e2b: "E2B",
  daytona: "Daytona",
  cloudflare: "Cloudflare Sandboxes",
};

/** What a provider can do. Unsupported features are hidden or rejected with a clear error. */
export interface ComputerCapabilities {
  desktop: boolean;
  remoteDesktop: boolean;
  shell: boolean;
  backgroundProcesses: boolean;
  files: boolean;
  /** Stopping keeps files and installed software. */
  persistentDisk: boolean;
  /** Stopping also keeps running processes and open windows. */
  persistentMemory: boolean;
  exposePorts: boolean;
  region: boolean;
  resources: boolean;
  image: boolean;
  resolution: boolean;
}

export interface ComputerSettings {
  enabled: boolean;
  provider: ComputerProviderId;
  autoStart: boolean;
  /** Minutes without bot or user activity before the computer is stopped. 0 disables it. */
  idleTimeoutMinutes: number;
  /** Stop (not delete) the computer when the app quits. */
  stopOnQuit: boolean;
  resolution: { width: number; height: number };
  /** Provider-specific image, template, or snapshot name. Empty uses the provider default. */
  image: string;
  region: string;
  cpus: number | null;
  memoryGb: number | null;
  diskGb: number | null;
  /** Cloudflare only: URL of the bridge Worker deployed in the user's account. */
  bridgeUrl: string;
}

export const defaultComputerSettings: ComputerSettings = {
  enabled: false,
  provider: "docker",
  autoStart: false,
  idleTimeoutMinutes: 30,
  stopOnQuit: true,
  resolution: { width: 1280, height: 800 },
  image: "",
  region: "",
  cpus: null,
  memoryGb: null,
  diskGb: null,
  bridgeUrl: "",
};

export const computerResolutions = [
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
] as const;

export type ComputerStatus =
  | "disabled"
  | "not_created"
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "error";

export type ComputerControlState = "idle" | "agent" | "user";

export interface ComputerState {
  status: ComputerStatus;
  provider: ComputerProviderId;
  capabilities: ComputerCapabilities;
  /** A short progress or failure message for the current status. */
  detail: string | null;
  control: ComputerControlState;
  /** The coworker holding or waiting to resume desktop control. */
  activeCoworkerId: string | null;
  /** Coworkers waiting for the desktop. */
  queuedCoworkerIds: string[];
  resolution: { width: number; height: number };
  workspacePath: string;
  /** Whether the selected provider holds a saved computer. */
  hasComputer: boolean;
  /** Providers other than the selected one that still hold a computer. */
  otherComputers: ComputerProviderId[];
  credentialConfigured: boolean;
}

export interface ComputerDesktopConnection {
  /** Local WebSocket address of the authenticated desktop tunnel. */
  url: string;
  password: string | null;
}

export interface ComputerCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface ComputerFileEntry {
  name: string;
  path: string;
  directory: boolean;
  size: number;
}

export interface ComputerTestResult {
  ok: boolean;
  message: string;
}

export const computerCredentialKey = (provider: ComputerProviderId): string =>
  `computer:${provider}:api-key`;

export const computerProviderNeedsCredential = (provider: ComputerProviderId): boolean =>
  provider !== "docker";
