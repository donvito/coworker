import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { ComputerManager } from "@main/computer/computer-manager";
import { DockerProvider } from "@main/computer/docker-provider";
import type { SandboxProvider } from "@main/computer/provider";
import { MemoryCredentialStore } from "@main/security/credential-store";
import type { ComputerProviderId } from "@shared/computer";

// Starts a real container. Run with COWORKER_DOCKER_TESTS=1 on a machine with Docker.
const enabled = process.env.COWORKER_DOCKER_TESTS === "1";

describe.skipIf(!enabled)("docker computer (real container)", () => {
  const values = new Map<string, unknown>([["computerInstanceId", `test${Date.now().toString(36)}`]]);
  const docker = new DockerProvider(join(process.cwd(), "resources", "computer", "docker"));
  const manager = new ComputerManager({
    store: { get: (key) => values.get(key), set: (key, value) => void values.set(key, value) },
    credentials: new MemoryCredentialStore(),
    providers: { docker } as unknown as Record<ComputerProviderId, SandboxProvider>,
    emit: () => undefined,
  });

  afterAll(async () => {
    await manager.destroy("docker").catch(() => undefined);
    await manager.shutdown();
  }, 120_000);

  it("starts a desktop, runs commands and input, serves VNC, and keeps files across a restart", async () => {
    await manager.initialize();
    await manager.updateSettings({ enabled: true, provider: "docker" });
    expect((await manager.test("docker")).ok).toBe(true);
    expect((await manager.start()).status).toBe("running");
    manager.grantTask("t", "c");

    const who = await manager.use("t", "c", (handle) => handle.exec("id -u && pwd"));
    expect(who.stdout.trim().split("\n")).toEqual(["1000", "/workspace"]);
    const privileged = await manager.use("t", "c", (handle) => handle.exec("cat /proc/1/status | grep CapEff"));
    expect(privileged.stdout).toMatch(/CapEff:\s+0000000000000000/);

    await manager.use("t", "c", (handle) => handle.writeFile("/workspace/keep.txt", Buffer.from("kept")));
    const listed = await manager.use("t", "c", (handle) => handle.listFiles("/workspace"));
    expect(listed.map((entry) => entry.name)).toContain("keep.txt");

    const shot = await manager.desktopAction("t", "c", async (handle) => {
      await handle.click(200, 200, "left", 1);
      await handle.typeText("hello");
      await handle.pressKeys(["ctrl", "a"]);
      return handle.screenshot();
    });
    expect(shot.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(shot.length).toBeGreaterThan(1000);
    // A complete PNG ends with its IEND chunk; a clipped transfer would not.
    expect(shot.subarray(-8).toString("hex")).toBe("49454e44ae426082");

    // The local tunnel reaches a VNC server that asks for authentication.
    const connection = await manager.desktopConnection();
    expect(connection.password).toBeTruthy();
    const greeting = await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(connection.url, ["binary"]);
      socket.on("message", (data) => {
        resolve(data.toString());
        socket.close();
      });
      socket.on("error", reject);
    });
    expect(greeting).toMatch(/^RFB 003\.\d{3}\n$/);

    await manager.restart();
    const kept = await manager.use("t", "c", (handle) => handle.readFile("/workspace/keep.txt"));
    expect(kept.toString()).toBe("kept");
  }, 600_000);
});
