import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { ComputerManager } from "@main/computer/computer-manager";
import { DesktopProxy } from "@main/computer/desktop-proxy";
import type { ComputerHandle, ComputerSessionRef, SandboxProvider } from "@main/computer/provider";
import { CoworkerDatabase } from "@main/db/database";
import { bundledComputerUseSkill, parseSkillMarkdown } from "@main/integrations/skills";
import { MemoryCredentialStore } from "@main/security/credential-store";
import { ToolGateway } from "@main/tools/tool-gateway";
import {
  computerProviderIds,
  type ComputerCapabilities,
  type ComputerProviderId,
  type ComputerState,
} from "@shared/computer";
import { defaultEnabledBundledSkillNames, toolNamesForSkills } from "@shared/skill-capabilities";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.allSettled(cleanups.splice(0).map((cleanup) => cleanup()));
});

const capabilities: ComputerCapabilities = {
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

const png = Buffer.from("89504e470d0a1a0a", "hex");

class FakeProvider implements SandboxProvider {
  readonly capabilities = capabilities;
  readonly log: string[] = [];
  readonly files = new Map<string, Buffer>();
  starts: Array<ComputerSessionRef | null> = [];
  destroyed: ComputerSessionRef[] = [];
  seenApiKeys: Array<string | null> = [];
  actionDelayMs = 0;
  startError: Error | null = null;

  constructor(readonly id: ComputerProviderId) {}

  async test() {
    return { ok: true, message: "ok" };
  }

  async start(context: { apiKey: string | null }, ref: ComputerSessionRef | null): Promise<ComputerHandle> {
    this.starts.push(ref);
    this.seenApiKeys.push(context.apiKey);
    if (this.startError) throw this.startError;
    const record = async (entry: string) => {
      this.log.push(`${entry}:start`);
      if (this.actionDelayMs) await new Promise((resolve) => setTimeout(resolve, this.actionDelayMs));
      this.log.push(`${entry}:end`);
    };
    return {
      ref: ref ?? { id: `${this.id}-1` },
      exec: async (command) => {
        this.log.push(`exec:${command}`);
        const probe = /^test -e '([^']+)'/.exec(command);
        if (probe) {
          return { exitCode: this.files.has(probe[1]!) ? 0 : 1, stdout: "", stderr: "", timedOut: false, truncated: false };
        }
        return { exitCode: 0, stdout: "done\n", stderr: "", timedOut: false, truncated: false };
      },
      readFile: async (path) => {
        const data = this.files.get(path);
        if (!data) throw new Error(`No such file: ${path}`);
        return data;
      },
      writeFile: async (path, data) => void this.files.set(path, data),
      listFiles: async (path) =>
        [...this.files.entries()]
          .filter(([file]) => file.slice(0, file.lastIndexOf("/")) === path)
          .map(([file, data]) => ({ name: file.slice(file.lastIndexOf("/") + 1), path: file, directory: false, size: data.length })),
      screenshot: async () => png,
      moveMouse: () => record("move"),
      click: (x, y) => record(`click:${x},${y}`),
      drag: () => record("drag"),
      scroll: () => record("scroll"),
      typeText: (text) => record(`type:${text}`),
      pressKeys: (keys) => record(`key:${keys.join("+")}`),
      openUrl: (url) => record(`open:${url}`),
      desktopEndpoint: async () => ({ url: "ws://127.0.0.1:1/websockify", headers: {}, password: "vnc" }),
      stop: async () => void this.log.push("stop"),
    };
  }

  async destroy(_context: unknown, ref: ComputerSessionRef) {
    this.destroyed.push(ref);
  }
}

function createManager(overrides: { agentHoldMs?: number; queueTimeoutMs?: number } = {}) {
  const values = new Map<string, unknown>();
  const credentials = new MemoryCredentialStore();
  const providers = Object.fromEntries(
    computerProviderIds.map((id) => [id, new FakeProvider(id)]),
  ) as Record<ComputerProviderId, FakeProvider>;
  const states: ComputerState[] = [];
  const build = () =>
    new ComputerManager({
      store: { get: (key) => values.get(key), set: (key, value) => void values.set(key, value) },
      credentials,
      providers,
      emit: (state) => states.push(state),
      coworkerName: (id) => `Bot ${id}`,
      ...overrides,
    });
  const manager = build();
  cleanups.push(() => manager.shutdown());
  return { manager, providers, credentials, states, values, build };
}

describe("computer-use skill", () => {
  it("is narrowly routed, opt-in, and declares only computer tools", () => {
    const skill = parseSkillMarkdown(bundledComputerUseSkill.content);
    expect(skill.name).toBe("computer-use");
    expect(skill.description).toMatch(/shared .*computer/i);
    expect(skill.description).toMatch(/Do not use/);
    expect(skill.description).toMatch(/your own computer/);
    expect(skill.description).toMatch(/workMode "shared-computer"/);
    expect(skill.content).toMatch(/Ask first/);
    expect(skill.description).toMatch(/"my computer"/);
    expect(defaultEnabledBundledSkillNames.has(skill.name)).toBe(false);
    const tools = toolNamesForSkills([skill]);
    expect(tools).toContain("computer.start_session");
    expect(tools).toContain("computer.execute");
    expect(tools.every((tool) => tool.startsWith("computer."))).toBe(true);
  });
});

describe("shared computer manager", () => {
  it("is disabled by default and refuses to start", async () => {
    const { manager } = createManager();
    await manager.initialize();
    expect(manager.state().status).toBe("disabled");
    await expect(manager.start()).rejects.toThrow("turned off");
  });

  it("keeps one computer, recovers it after a restart, and keeps credentials away from state", async () => {
    const { manager, providers, credentials, build } = createManager();
    await manager.initialize();
    await manager.updateSettings({ enabled: true, provider: "e2b" });
    await expect(manager.start()).rejects.toThrow("credential");
    await manager.setCredential("e2b", "secret-provider-key");
    const [first, second] = await Promise.all([manager.start(), manager.start()]);
    expect(first.status).toBe("running");
    expect(second.status).toBe("running");
    expect(providers.e2b.starts).toEqual([null]);
    expect(providers.e2b.seenApiKeys).toEqual(["secret-provider-key"]);
    expect(JSON.stringify(manager.state())).not.toContain("secret-provider-key");
    expect(JSON.stringify(manager.getSettings())).not.toContain("secret-provider-key");
    expect(await credentials.has("computer:e2b:session")).toBe(true);

    await manager.stop();
    expect(manager.state().status).toBe("stopped");

    // A new app process reconnects to the same computer instead of creating one.
    const next = build();
    cleanups.push(() => next.shutdown());
    await next.initialize();
    expect(next.state().status).toBe("stopped");
    await next.start();
    expect(providers.e2b.starts).toEqual([null, { id: "e2b-1" }]);
  });

  it("does not create a computer when the session reference cannot be stored", async () => {
    const { manager, providers, credentials } = createManager();
    await manager.updateSettings({ enabled: true });
    credentials.set = async () => {
      throw new Error("Secure credential storage is not available on this computer");
    };
    await expect(manager.start()).rejects.toThrow("Secure credential storage");
    expect(providers.docker.starts).toHaveLength(0);
    expect(manager.state().status).toBe("error");
  });

  it("keeps a running computer connected when its deletion is refused", async () => {
    const { manager, providers } = createManager();
    await manager.updateSettings({ enabled: true });
    await manager.start();
    providers.docker.destroy = async () => {
      throw new Error("refused");
    };
    await expect(manager.destroy("docker")).rejects.toThrow("refused");
    expect(manager.state().status).toBe("running");
    expect((await manager.stop()).status).toBe("stopped");
  });

  it("does not report a saved computer when the first start fails", async () => {
    const { manager, providers } = createManager();
    await manager.initialize();
    await manager.updateSettings({ enabled: true, provider: "docker" });
    expect(manager.state().hasComputer).toBe(false);
    providers.docker.startError = new Error("Docker was not found");
    await expect(manager.start()).rejects.toThrow("Docker was not found");
    expect(manager.state().status).toBe("error");
    expect(manager.state().hasComputer).toBe(false);

    providers.docker.startError = null;
    await manager.start();
    expect(manager.state().hasComputer).toBe(true);
    await manager.stop();
    expect(manager.state().hasComputer).toBe(true);
  });

  it("keeps coming-soon providers unselectable", async () => {
    const { manager, values } = createManager();
    await manager.initialize();
    await expect(manager.updateSettings({ provider: "cloudflare" })).rejects.toThrow("coming soon");
    expect(manager.getSettings().provider).toBe("docker");

    values.set("computer", { provider: "cloudflare" });
    expect(manager.getSettings().provider).toBe("docker");
  });

  it("never destroys a computer when the provider changes", async () => {
    const { manager, providers } = createManager();
    await manager.initialize();
    await manager.updateSettings({ enabled: true, provider: "docker" });
    await manager.start();
    await expect(manager.updateSettings({ provider: "e2b" })).rejects.toThrow("Stop the computer");
    await manager.stop();
    const switched = await manager.updateSettings({ provider: "e2b" });
    expect(switched.provider).toBe("e2b");
    expect(switched.status).toBe("not_created");
    expect(switched.otherComputers).toEqual(["docker"]);
    expect(providers.docker.destroyed).toEqual([]);

    await manager.destroy("docker");
    expect(providers.docker.destroyed).toEqual([{ id: "docker-1" }]);
    expect(manager.state().otherComputers).toEqual([]);
  });

  it("requires a task grant and runs desktop actions one at a time", async () => {
    const { manager, providers } = createManager();
    await manager.initialize();
    await manager.updateSettings({ enabled: true });
    await manager.start();
    await expect(manager.desktopAction("t1", "a", (handle) => handle.click(1, 1, "left", 1))).rejects.toThrow(
      "no permission",
    );
    manager.grantTask("t1", "a");
    providers.docker.actionDelayMs = 20;
    await Promise.all([
      manager.desktopAction("t1", "a", (handle) => handle.click(1, 1, "left", 1)),
      manager.desktopAction("t1", "a", (handle) => handle.click(2, 2, "left", 1)),
    ]);
    expect(providers.docker.log.filter((entry) => entry.startsWith("click"))).toEqual([
      "click:1,1:start",
      "click:1,1:end",
      "click:2,2:start",
      "click:2,2:end",
    ]);
    expect(manager.state()).toMatchObject({ control: "agent", activeCoworkerId: "a" });
  });

  it("queues a second coworker until the first one is done", async () => {
    const { manager, providers } = createManager({ agentHoldMs: 10_000 });
    await manager.initialize();
    await manager.updateSettings({ enabled: true });
    await manager.start();
    manager.grantTask("t1", "a");
    manager.grantTask("t2", "b");
    await manager.desktopAction("t1", "a", (handle) => handle.typeText("one"));
    let done = false;
    const waiting = manager.desktopAction("t2", "b", (handle) => handle.typeText("two")).then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    expect(manager.state().queuedCoworkerIds).toEqual(["b"]);
    manager.releaseTask("t1");
    await waiting;
    expect(manager.state().activeCoworkerId).toBe("b");
    expect(providers.docker.log).toContain("type:two:end");
  });

  it("pauses coworkers while the user has control and resumes them afterwards", async () => {
    const { manager, providers } = createManager({ queueTimeoutMs: 60 });
    await manager.initialize();
    await manager.updateSettings({ enabled: true });
    await manager.start();
    manager.grantTask("t1", "a");
    expect(manager.takeUserControl().control).toBe("user");

    const blocked = manager.desktopAction("t1", "a", (handle) => handle.typeText("blocked"));
    await expect(blocked).rejects.toThrow("The user has control");
    expect(providers.docker.log.some((entry) => entry.startsWith("type:blocked"))).toBe(false);
    // Shell and file work does not need the desktop.
    await expect(manager.use("t1", "a", (handle) => handle.exec("ls"))).resolves.toMatchObject({ exitCode: 0 });

    const resumed = manager.desktopAction("t1", "a", (handle) => handle.typeText("resumed"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(manager.releaseUserControl().control).not.toBe("user");
    await resumed;
    expect(providers.docker.log).toContain("type:resumed:end");
  });

  it("stops the computer and clears control when it is disabled", async () => {
    const { manager, providers } = createManager();
    await manager.initialize();
    await manager.updateSettings({ enabled: true });
    await manager.start();
    manager.takeUserControl();
    const state = await manager.updateSettings({ enabled: false });
    expect(state).toMatchObject({ status: "disabled", control: "idle" });
    expect(providers.docker.log).toContain("stop");
  });
});

describe("computer tools through the tool gateway", () => {
  async function setup() {
    const root = await mkdtemp(join(tmpdir(), "coworker-computer-"));
    const workspacePath = join(root, "workspace");
    await mkdir(workspacePath);
    const database = new CoworkerDatabase(":memory:");
    const { manager, providers } = createManager();
    await manager.initialize();
    await manager.updateSettings({ enabled: true });
    cleanups.push(async () => {
      database.close();
      await rm(root, { recursive: true, force: true });
    });
    const skill = database.upsertSkill(bundledComputerUseSkill);
    const coworker = database.createCoworker(
      {
        name: "Computer coworker",
        role: "Operator",
        systemPrompt: "Use the shared computer carefully.",
        modelProvider: "demo",
        modelName: "faux-1",
        enabledTools: [],
        enabledSkillIds: [skill.id],
      },
      workspacePath,
    );
    const task = database.createTask({ coworkerId: coworker.id, title: "Use computer", input: "Do it." });
    const gateway = new ToolGateway(database, new MemoryCredentialStore(), join(root, "outbox"), {
      computer: manager,
    });
    let call = 0;
    const request = (toolName: string, args: unknown) =>
      gateway.request({ task, coworker, toolCallId: `call-${++call}`, toolName, arguments: args });
    return { database, manager, providers, coworker, task, gateway, request, workspacePath };
  }

  it("needs one approval per task, then runs shell, desktop, and file tools with redacted audit", async () => {
    const { database, providers, coworker, gateway, request, workspacePath, manager, task } = await setup();

    await expect(request("computer.execute", { command: "ls" })).rejects.toThrow("no permission");

    const requested = await request("computer.start_session", { goal: "Install a package" });
    expect(requested.kind).toBe("approval");
    if (requested.kind !== "approval") return;
    expect(providers.docker.starts).toEqual([]);
    await gateway.executeApproval(
      database.decideApproval({ approvalId: requested.approval.id, decision: "approve" }),
      coworker,
    );
    expect(providers.docker.starts).toEqual([null]);

    const executed = await request("computer.execute", { command: "echo hi" });
    expect(executed).toMatchObject({ kind: "completed", result: { exitCode: 0, stdout: "done\n" } });

    const shot = await request("computer.screenshot", {});
    expect(shot).toMatchObject({
      kind: "completed",
      result: { __coworkerRichToolResult: true, content: [{ type: "text" }, { type: "image", mimeType: "image/png" }] },
    });

    await request("computer.act", { action: { kind: "type", text: "Sensitive typed value" } });
    await request("computer.write_file", { path: "notes/a.txt", content: "Sensitive file body" });
    expect(providers.docker.files.get("/workspace/notes/a.txt")?.toString()).toBe("Sensitive file body");
    const audit = JSON.stringify(database.listToolCalls());
    expect(audit).not.toContain("Sensitive typed value");
    expect(audit).not.toContain("Sensitive file body");
    expect(audit).not.toContain(png.toString("base64"));

    expect(
      await request("computer.act", { action: { kind: "open_url", url: "file:///etc/passwd" } }),
    ).toMatchObject({ kind: "denied" });
    expect(
      await request("computer.act", { action: { kind: "click", x: 99_999, y: 5 } }),
    ).toMatchObject({ kind: "denied" });
    expect(providers.docker.log.some((entry) => entry.startsWith("open:") || entry.startsWith("click:"))).toBe(false);

    const downloaded = await request("computer.download_file", { computerPath: "notes/a.txt" });
    expect(downloaded.kind).toBe("completed");
    expect(await readFile(join(workspacePath, "a.txt"), "utf8")).toBe("Sensitive file body");
    expect(database.listArtifacts().some((artifact) => artifact.filePath.endsWith("a.txt"))).toBe(true);

    // A download never replaces an existing workspace file or a saved context file.
    providers.docker.files.set("/workspace/notes/a.txt", Buffer.from("replaced"));
    const again = await request("computer.download_file", { computerPath: "notes/a.txt" }).then(
      (outcome) => outcome.kind,
      () => "failed",
    );
    expect(again).not.toBe("completed");
    expect(await readFile(join(workspacePath, "a.txt"), "utf8")).toBe("Sensitive file body");
    const memory = await request("computer.download_file", { computerPath: "notes/a.txt", workspacePath: "MEMORY.md" }).then(
      (outcome) => outcome.kind,
      () => "failed",
    );
    expect(memory).not.toBe("completed");

    // An absolute destination is accepted only inside the coworker's own workspace.
    const inside = await request("computer.download_file", {
      computerPath: "notes/a.txt",
      workspacePath: join(workspacePath, "copies", "b.txt"),
    });
    expect(inside.kind).toBe("completed");
    expect(await readFile(join(workspacePath, "copies", "b.txt"), "utf8")).toBe("replaced");
    await expect(
      request("computer.download_file", { computerPath: "notes/a.txt", workspacePath: "/workspace/notes/c.txt" }),
    ).rejects.toThrow(/relative path in your own workspace/);

    // An upload never replaces a computer file unless asked to.
    await expect(
      request("computer.upload_file", { workspacePath: "a.txt", computerPath: "notes/a.txt" }),
    ).rejects.toThrow(/already exists on the computer/);
    expect(providers.docker.files.get("/workspace/notes/a.txt")?.toString()).toBe("replaced");
    const replaced = await request("computer.upload_file", {
      workspacePath: "a.txt",
      computerPath: "notes/a.txt",
      overwrite: true,
    });
    expect(replaced.kind).toBe("completed");
    expect(providers.docker.files.get("/workspace/notes/a.txt")?.toString()).toBe("Sensitive file body");

    // Uploads cannot read outside the coworker's workspace.
    const escaped = await request("computer.upload_file", { workspacePath: "../../../etc/passwd" }).then(
      (outcome) => outcome.kind,
      () => "failed",
    );
    expect(escaped).not.toBe("completed");
    expect(providers.docker.files.has("/workspace/passwd")).toBe(false);

    // The grant ends with the task.
    manager.releaseTask(task.id);
    await expect(request("computer.execute", { command: "ls" })).rejects.toThrow("no permission");
  });
});

describe("desktop proxy", () => {
  it("relays only connections that carry its secret path and hides the upstream address", async () => {
    const upstream = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    let seenAuth: string | undefined;
    upstream.on("connection", (socket, request) => {
      seenAuth = request.headers.authorization;
      socket.on("message", (data, binary) => socket.send(data, { binary }));
    });
    await new Promise((resolve) => upstream.once("listening", resolve));
    const port = (upstream.address() as { port: number }).port;
    const proxy = new DesktopProxy(async () => ({
      url: `ws://127.0.0.1:${port}/websockify`,
      headers: { Authorization: "Bearer provider-secret" },
      password: null,
    }));
    cleanups.push(async () => {
      await proxy.close();
      upstream.close();
    });
    const url = await proxy.url();
    expect(url).toMatch(/^ws:\/\/localhost:\d+\/desktop\/[\w-]{20,}$/);
    expect(url).not.toContain(String(port));

    const echoed = await new Promise<Buffer>((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.on("open", () => socket.send(Buffer.from([1, 2, 3])));
      socket.on("message", (data) => {
        resolve(data as Buffer);
        socket.close();
      });
      socket.on("error", reject);
    });
    expect([...echoed]).toEqual([1, 2, 3]);
    expect(seenAuth).toBe("Bearer provider-secret");

    const rejected = await new Promise<boolean>((resolve) => {
      const socket = new WebSocket(url.replace(/\/desktop\/.*/, "/desktop/wrong-token"));
      socket.on("open", () => resolve(false));
      socket.on("error", () => resolve(true));
    });
    expect(rejected).toBe(true);
  });
});

describe("provider safeguards", () => {
  it("picks a desktop size Daytona supports", async () => {
    const { nearestDaytonaResolution } = await import("@main/computer/daytona-provider");
    expect(nearestDaytonaResolution({ width: 1280, height: 800 })).toEqual({ width: 1280, height: 720 });
    expect(nearestDaytonaResolution({ width: 1920, height: 1080 })).toEqual({ width: 1920, height: 1080 });
  });

  it("restarts a Daytona desktop whose window manager missed its startup deadline", async () => {
    const { startDesktop } = await import("@main/computer/daytona-provider");
    const notReady = Object.assign(
      new Error("desktop failed: the window manager did not claim the screen within 20s (see wm.err); call POST /computeruse/restart"),
      { name: "DesktopNotReadyError" },
    );
    const calls: string[] = [];
    const sandbox = (startError: Error | null) =>
      ({
        exec: async (command: string) => {
          if (command.includes("use_compositing")) calls.push("disable-compositing");
          return { exitCode: 0, stdout: "", stderr: "" };
        },
        computerUse: {
          start: async () => {
            calls.push("start");
            if (startError) throw startError;
          },
          restart: async () => {
            calls.push("restart");
          },
        },
      }) as never;
    const resolution = { width: 1280, height: 720 };
    const progress: string[] = [];
    await startDesktop(sandbox(notReady), resolution, (message) => progress.push(message));
    expect(calls).toEqual(["disable-compositing", "start", "restart"]);
    expect(progress).toEqual(["Restarting the desktop…"]);

    calls.length = 0;
    await startDesktop(sandbox(new Error("desktop already running (409 conflict)")), resolution, () => undefined);
    expect(calls).toEqual(["disable-compositing", "start"]);

    await expect(startDesktop(sandbox(new Error("quota exceeded")), resolution, () => undefined)).rejects.toThrow(
      "quota exceeded",
    );
  });

  it("refuses to send the Cloudflare bridge token over plain HTTP to a remote host", async () => {
    const { CloudflareProvider } = await import("@main/computer/cloudflare-provider");
    const provider = new CloudflareProvider();
    const context = (bridgeUrl: string) =>
      ({
        instanceId: "i",
        apiKey: "token",
        onProgress: () => undefined,
        settings: { bridgeUrl, resolution: { width: 1280, height: 800 } },
      }) as never;
    const result = await provider.test(context("http://bridge.example.com"));
    expect(result).toMatchObject({ ok: false });
    expect(result.message).toContain("https://");
  });
});

describe("Daytona VNC bridge", () => {
  it("relays VNC bytes over a WebSocket with the binary subprotocol", async () => {
    const { spawn, spawnSync } = await import("node:child_process");
    const net = await import("node:net");
    if (spawnSync("python3", ["--version"]).status !== 0) return;
    const freePort = () =>
      new Promise<number>((resolve) => {
        const probe = net.createServer().listen(0, "127.0.0.1", () => {
          const { port } = probe.address() as { port: number };
          probe.close(() => resolve(port));
        });
      });
    const vnc = net.createServer((socket) => {
      socket.write("RFB 003.008\n");
      socket.on("data", (data) => socket.write(data));
    });
    await new Promise<void>((resolve) => vnc.listen(0, "127.0.0.1", resolve));
    const vncPort = (vnc.address() as { port: number }).port;
    const listenPort = await freePort();
    const bridge = spawn("python3", [
      join(process.cwd(), "resources", "computer", "daytona", "vnc-bridge.py"),
      String(listenPort),
      String(vncPort),
    ]);
    cleanups.push(async () => {
      bridge.kill();
      await new Promise<void>((resolve) => vnc.close(() => resolve()));
    });

    let socket: WebSocket | null = null;
    for (let attempt = 0; attempt < 50 && !socket; attempt += 1) {
      socket = await new Promise<WebSocket | null>((resolve) => {
        const candidate = new WebSocket(`ws://127.0.0.1:${listenPort}/websockify`, ["binary"]);
        candidate.once("open", () => resolve(candidate));
        candidate.once("error", () => setTimeout(() => resolve(null), 100));
      });
    }
    expect(socket?.protocol).toBe("binary");
    const received: Buffer[] = [];
    socket!.on("message", (data: Buffer) => received.push(Buffer.from(data)));
    const total = () => Buffer.concat(received).length;
    await expect.poll(() => total()).toBe(12);
    expect(Buffer.concat(received).toString()).toBe("RFB 003.008\n");
    const large = Buffer.alloc(70_000, 7);
    socket!.send(large);
    await expect.poll(() => total(), { timeout: 5000 }).toBe(12 + large.length);
    expect(Buffer.concat(received).subarray(12).equals(large)).toBe(true);
    socket!.close();
  });
});
