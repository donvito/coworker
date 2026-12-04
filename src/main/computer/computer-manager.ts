import { randomBytes } from "node:crypto";
import { z } from "zod";
import {
  computerCredentialKey,
  computerProviderAvailable,
  computerProviderIds,
  computerProviderLabels,
  computerProviderNeedsCredential,
  defaultComputerSettings,
  type ComputerDesktopConnection,
  type ComputerProviderId,
  type ComputerSettings,
  type ComputerState,
  type ComputerStatus,
  type ComputerTestResult,
} from "@shared/computer";
import type { CredentialStore } from "@main/security/credential-store";
import { DesktopProxy } from "./desktop-proxy";
import {
  workspacePath,
  type ComputerHandle,
  type ComputerSessionRef,
  type ProviderContext,
  type SandboxProvider,
} from "./provider";

export const computerSettingsSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum(computerProviderIds),
  autoStart: z.boolean(),
  idleTimeoutMinutes: z.number().int().min(0).max(24 * 60),
  stopOnQuit: z.boolean(),
  resolution: z.object({
    width: z.number().int().min(640).max(3840),
    height: z.number().int().min(480).max(2160),
  }),
  image: z.string().trim().max(300),
  region: z.string().trim().max(100),
  cpus: z.number().min(0.5).max(64).nullable(),
  memoryGb: z.number().min(0.5).max(256).nullable(),
  diskGb: z.number().min(1).max(1000).nullable(),
  bridgeUrl: z
    .string()
    .trim()
    .max(500)
    .refine((value) => value === "" || /^https?:\/\//.test(value), "Enter an http(s) URL"),
});

export interface ComputerSettingStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export interface ComputerManagerOptions {
  store: ComputerSettingStore;
  credentials: CredentialStore;
  providers: Record<ComputerProviderId, SandboxProvider>;
  emit(state: ComputerState): void;
  coworkerName?(coworkerId: string): string;
  /** How long a bot keeps the desktop after its last action. */
  agentHoldMs?: number;
  /** How long a queued bot waits for the desktop before giving up. */
  queueTimeoutMs?: number;
}

interface DesktopOwner {
  taskId: string;
  coworkerId: string;
}

interface DesktopWaiter extends DesktopOwner {
  resolve(): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

const sessionKey = (provider: ComputerProviderId) => `computer:${provider}:session`;

/**
 * The single shared computer of this app instance: lifecycle, recovery,
 * per-task grants, and who may drive the graphical desktop.
 */
export class ComputerManager {
  private handle: ComputerHandle | null = null;
  private status: ComputerStatus = "not_created";
  private detail: string | null = null;
  private transition: Promise<unknown> | null = null;
  private readonly sessions = new Map<ComputerProviderId, ComputerSessionRef>();
  private readonly configured = new Set<ComputerProviderId>();
  private readonly grants = new Map<string, string>();
  private userControl = false;
  private owner: DesktopOwner | null = null;
  private ownerTimer: NodeJS.Timeout | null = null;
  private readonly waiters: DesktopWaiter[] = [];
  private desktopChain: Promise<unknown> = Promise.resolve();
  private lastActivity = Date.now();
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly proxy = new DesktopProxy(async () => (await this.running()).desktopEndpoint());

  constructor(private readonly options: ComputerManagerOptions) {}

  getSettings(): ComputerSettings {
    const parsed = computerSettingsSchema.safeParse({
      ...defaultComputerSettings,
      ...(this.options.store.get("computer") as object | undefined),
    });
    if (!parsed.success) return defaultComputerSettings;
    return computerProviderAvailable(parsed.data.provider)
      ? parsed.data
      : { ...parsed.data, provider: defaultComputerSettings.provider };
  }

  private instanceId(): string {
    const stored = this.options.store.get("computerInstanceId");
    if (typeof stored === "string" && /^[a-f0-9]{8}$/.test(stored)) return stored;
    const created = randomBytes(4).toString("hex");
    this.options.store.set("computerInstanceId", created);
    return created;
  }

  private get provider(): SandboxProvider {
    return this.options.providers[this.getSettings().provider];
  }

  private async context(provider = this.getSettings().provider, apiKey?: string): Promise<ProviderContext> {
    return {
      instanceId: this.instanceId(),
      settings: this.getSettings(),
      apiKey: apiKey ?? (await this.options.credentials.get(computerCredentialKey(provider)).catch(() => null)),
      onProgress: (message) => {
        this.detail = message;
        this.changed();
      },
    };
  }

  async initialize(): Promise<void> {
    for (const provider of computerProviderIds) {
      const stored = await this.options.credentials.get(sessionKey(provider)).catch(() => null);
      if (stored) {
        try {
          this.sessions.set(provider, JSON.parse(stored) as ComputerSessionRef);
        } catch {
          // An unreadable record is treated as no computer.
        }
      }
      if (await this.options.credentials.has(computerCredentialKey(provider)).catch(() => false)) {
        this.configured.add(provider);
      }
    }
    const settings = this.getSettings();
    this.status = this.restingStatus();
    this.idleTimer = setInterval(() => void this.stopWhenIdle(), 30_000);
    this.idleTimer.unref();
    if (settings.enabled && settings.autoStart) void this.start().catch(() => undefined);
  }

  private restingStatus(): ComputerStatus {
    const settings = this.getSettings();
    if (!settings.enabled) return "disabled";
    return this.sessions.has(settings.provider) ? "stopped" : "not_created";
  }

  state(): ComputerState {
    const settings = this.getSettings();
    return {
      status: this.status,
      provider: settings.provider,
      capabilities: this.provider.capabilities,
      detail: this.detail,
      control: this.userControl ? "user" : this.owner ? "agent" : "idle",
      activeCoworkerId: this.owner?.coworkerId ?? null,
      queuedCoworkerIds: [...new Set(this.waiters.map((waiter) => waiter.coworkerId))],
      resolution: this.handle?.resolution ?? settings.resolution,
      workspacePath,
      hasComputer: this.sessions.has(settings.provider),
      otherComputers: [...this.sessions.keys()].filter((provider) => provider !== settings.provider),
      credentialConfigured:
        !computerProviderNeedsCredential(settings.provider) || this.configured.has(settings.provider),
    };
  }

  private changed(): void {
    this.options.emit(this.state());
  }

  private touch(): void {
    this.lastActivity = Date.now();
  }

  async updateSettings(patch: Partial<ComputerSettings>): Promise<ComputerState> {
    const previous = this.getSettings();
    const next = computerSettingsSchema.parse({ ...previous, ...patch });
    if (!computerProviderAvailable(next.provider)) {
      throw new Error(`${computerProviderLabels[next.provider]} is coming soon`);
    }
    if (this.transition) await this.transition;
    const busy = this.handle !== null;
    if (busy && next.provider !== previous.provider) {
      throw new Error("Stop the computer before changing the sandbox provider");
    }
    if (busy && !next.enabled) await this.stop();
    this.options.store.set("computer", next);
    if (!this.handle) {
      this.status = this.restingStatus();
      this.detail = null;
    }
    this.changed();
    return this.state();
  }

  async setCredential(provider: ComputerProviderId, apiKey: string | null): Promise<ComputerState> {
    const key = computerCredentialKey(provider);
    if (apiKey) {
      await this.options.credentials.set(key, apiKey);
      this.configured.add(provider);
    } else {
      await this.options.credentials.delete(key);
      this.configured.delete(provider);
    }
    this.changed();
    return this.state();
  }

  async test(provider: ComputerProviderId, apiKey?: string, bridgeUrl?: string): Promise<ComputerTestResult> {
    try {
      const context = await this.context(provider, apiKey || undefined);
      if (bridgeUrl !== undefined) context.settings = { ...context.settings, bridgeUrl };
      context.onProgress = () => undefined;
      return await this.options.providers[provider].test(context);
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  private async saveSession(provider: ComputerProviderId, ref: ComputerSessionRef | null): Promise<void> {
    if (ref) {
      this.sessions.set(provider, ref);
      await this.options.credentials.set(sessionKey(provider), JSON.stringify(ref));
    } else {
      this.sessions.delete(provider);
      await this.options.credentials.delete(sessionKey(provider));
    }
  }

  /** Lifecycle changes run one at a time; callers of the same change share it. */
  /** Commands and file transfers in flight; the computer is not idle while any run. */
  private busy = 0;

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const run = (this.transition ?? Promise.resolve()).catch(() => undefined).then(work);
    const tracked: Promise<unknown> = run
      .catch(() => undefined)
      .finally(() => {
        if (this.transition === tracked) this.transition = null;
      });
    this.transition = tracked;
    return run;
  }

  start(): Promise<ComputerState> {
    return this.serialize(async () => {
      const settings = this.getSettings();
      if (!settings.enabled) throw new Error("The shared computer is turned off in Settings");
      if (this.handle) return this.state();
      this.status = "starting";
      this.detail = "Starting…";
      this.changed();
      try {
        const context = await this.context();
        if (computerProviderNeedsCredential(settings.provider) && !context.apiKey) {
          throw new Error("Add the provider credential in Settings → Computer first");
        }
        // Without somewhere safe to keep the session reference the computer could not be found again.
        const probe = `${sessionKey(settings.provider)}:probe`;
        await this.options.credentials.set(probe, "1");
        await this.options.credentials.delete(probe).catch(() => undefined);
        const handle = await this.provider.start(context, this.sessions.get(settings.provider) ?? null);
        try {
          await this.saveSession(settings.provider, handle.ref);
        } catch (error) {
          await handle.stop().catch(() => undefined);
          throw error;
        }
        await handle
          .exec(
            `mkdir -p ${workspacePath} 2>/dev/null || (sudo mkdir -p ${workspacePath} && sudo chown "$(id -u):$(id -g)" ${workspacePath})`,
            { cwd: "/", timeoutMs: 15_000 },
          )
          .catch(() => undefined);
        this.handle = handle;
        this.status = "running";
        this.detail = null;
        this.touch();
      } catch (error) {
        this.status = "error";
        this.detail = error instanceof Error ? error.message : String(error);
        this.changed();
        throw error;
      }
      this.changed();
      return this.state();
    });
  }

  stop(): Promise<ComputerState> {
    return this.serialize(async () => {
      const handle = this.handle;
      if (!handle) {
        this.status = this.restingStatus();
        this.detail = null;
        this.changed();
        return this.state();
      }
      this.status = "stopping";
      this.detail = null;
      this.changed();
      this.handle = null;
      this.proxy.disconnectViewers();
      this.resetControl("The computer was stopped");
      try {
        await handle.stop();
        this.status = this.restingStatus();
      } catch (error) {
        this.status = "error";
        this.detail = error instanceof Error ? error.message : String(error);
      }
      this.changed();
      return this.state();
    });
  }

  async restart(): Promise<ComputerState> {
    await this.stop();
    return this.start();
  }

  /** Permanently delete a provider's computer. Only ever called on an explicit user request. */
  destroy(provider: ComputerProviderId = this.getSettings().provider): Promise<ComputerState> {
    return this.serialize(async () => {
      const ref = this.sessions.get(provider);
      // A refused deletion leaves the running computer connected so it can still be stopped.
      if (ref) await this.options.providers[provider].destroy(await this.context(provider), ref);
      if (provider === this.getSettings().provider && this.handle) {
        this.handle = null;
        this.proxy.disconnectViewers();
        this.resetControl("The computer was deleted");
      }
      if (ref) await this.saveSession(provider, null);
      this.status = this.restingStatus();
      this.detail = null;
      this.changed();
      return this.state();
    });
  }

  /** The running computer, started on demand when it is enabled. */
  async running(): Promise<ComputerHandle> {
    if (this.transition) await this.transition;
    if (!this.handle) await this.start();
    if (!this.handle) throw new Error("The shared computer is not running");
    this.touch();
    return this.handle;
  }

  private async stopWhenIdle(): Promise<void> {
    const minutes = this.getSettings().idleTimeoutMinutes;
    if (!this.handle || this.transition) return;
    if (this.userControl || this.owner || this.busy > 0 || this.proxy.viewers > 0) this.touch();
    if (minutes > 0 && Date.now() - this.lastActivity >= minutes * 60_000) {
      await this.stop().catch(() => undefined);
      return;
    }
    await this.handle.keepAlive?.().catch(() => undefined);
  }

  async desktopConnection(): Promise<ComputerDesktopConnection> {
    const handle = await this.running();
    const endpoint = await handle.desktopEndpoint();
    return { url: await this.proxy.url(), password: endpoint.password };
  }

  // Per-task permission -----------------------------------------------------

  grantTask(taskId: string, coworkerId: string): void {
    this.grants.set(taskId, coworkerId);
  }

  requireGrant(taskId: string, coworkerId: string): void {
    if (this.grants.get(taskId) !== coworkerId) {
      throw new Error("This task has no permission to use the computer. Call computer.start_session first.");
    }
  }

  releaseTask(taskId: string): void {
    this.grants.delete(taskId);
    for (const waiter of this.waiters.filter((candidate) => candidate.taskId === taskId)) {
      this.removeWaiter(waiter);
      waiter.reject(new Error("The task ended while waiting for the desktop"));
    }
    if (this.owner?.taskId === taskId) this.releaseOwner();
  }

  // Desktop control ---------------------------------------------------------

  takeUserControl(): ComputerState {
    this.userControl = true;
    if (this.ownerTimer) clearTimeout(this.ownerTimer);
    this.ownerTimer = null;
    this.touch();
    this.changed();
    return this.state();
  }

  releaseUserControl(): ComputerState {
    this.userControl = false;
    // The bot that was interrupted keeps its turn; otherwise the queue moves on.
    if (this.owner) this.holdOwner();
    this.pump();
    this.changed();
    return this.state();
  }

  private removeWaiter(waiter: DesktopWaiter): void {
    clearTimeout(waiter.timer);
    const index = this.waiters.indexOf(waiter);
    if (index >= 0) this.waiters.splice(index, 1);
  }

  private holdOwner(): void {
    if (this.ownerTimer) clearTimeout(this.ownerTimer);
    this.ownerTimer = setTimeout(() => this.releaseOwner(), this.options.agentHoldMs ?? 60_000);
    this.ownerTimer.unref();
  }

  private releaseOwner(): void {
    if (this.ownerTimer) clearTimeout(this.ownerTimer);
    this.ownerTimer = null;
    this.owner = null;
    this.pump();
    this.changed();
  }

  private resetControl(reason: string): void {
    for (const waiter of [...this.waiters]) {
      this.removeWaiter(waiter);
      waiter.reject(new Error(reason));
    }
    if (this.ownerTimer) clearTimeout(this.ownerTimer);
    this.ownerTimer = null;
    this.owner = null;
    this.userControl = false;
  }

  private pump(): void {
    if (this.userControl) return;
    if (!this.owner) {
      const next = this.waiters[0];
      if (!next) return;
      this.owner = { taskId: next.taskId, coworkerId: next.coworkerId };
    }
    for (const waiter of this.waiters.filter((candidate) => candidate.taskId === this.owner!.taskId)) {
      this.removeWaiter(waiter);
      waiter.resolve();
    }
  }

  private acquire(taskId: string, coworkerId: string): Promise<void> {
    if (!this.userControl && (!this.owner || this.owner.taskId === taskId)) {
      this.owner = { taskId, coworkerId };
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter: DesktopWaiter = {
        taskId,
        coworkerId,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.removeWaiter(waiter);
          const holder = this.userControl
            ? "The user has control of the computer"
            : `${this.owner ? (this.options.coworkerName?.(this.owner.coworkerId) ?? "Another coworker") : "Another coworker"} is using the desktop`;
          reject(new Error(`${holder}. Try again later or continue with shell and file tools.`));
          this.changed();
        }, this.options.queueTimeoutMs ?? 120_000),
      };
      this.waiters.push(waiter);
      this.changed();
    });
  }

  /**
   * Run one mouse, keyboard, or screen action for a task. Actions never
   * interleave, and wait while the user or another bot holds the desktop.
   */
  async desktopAction<T>(
    taskId: string,
    coworkerId: string,
    action: (handle: ComputerHandle) => Promise<T>,
  ): Promise<T> {
    this.requireGrant(taskId, coworkerId);
    const handle = await this.running();
    await this.acquire(taskId, coworkerId);
    if (this.ownerTimer) clearTimeout(this.ownerTimer);
    this.changed();
    const run = this.desktopChain.catch(() => undefined).then(async () => {
      // The user may have taken control while this action was queued.
      if (this.userControl) await this.acquire(taskId, coworkerId);
      if (this.handle !== handle) throw new Error("The computer was stopped");
      return action(handle);
    });
    this.desktopChain = run.catch(() => undefined);
    try {
      return await run;
    } finally {
      this.touch();
      if (this.owner?.taskId === taskId && !this.userControl) this.holdOwner();
    }
  }

  /** Shell and file work does not need the desktop and may run concurrently. */
  async use<T>(taskId: string, coworkerId: string, action: (handle: ComputerHandle) => Promise<T>): Promise<T> {
    this.requireGrant(taskId, coworkerId);
    const handle = await this.running();
    this.busy += 1;
    try {
      return await action(handle);
    } finally {
      this.busy -= 1;
      this.touch();
    }
  }

  async shutdown(): Promise<void> {
    if (this.idleTimer) clearInterval(this.idleTimer);
    if (this.handle && this.getSettings().stopOnQuit) await this.stop().catch(() => undefined);
    this.resetControl("The app is closing");
    await this.proxy.close();
  }
}
