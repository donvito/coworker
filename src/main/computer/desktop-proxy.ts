import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import type { DesktopEndpoint } from "./provider";

/**
 * Loopback WebSocket tunnel between the app window and a provider's VNC
 * stream. Provider URLs and access tokens stay in the main process.
 */
export class DesktopProxy {
  private server: WebSocketServer | null = null;
  private readonly token = randomBytes(24).toString("base64url");
  private readonly clients = new Set<WebSocket>();

  constructor(private readonly endpoint: () => Promise<DesktopEndpoint>) {}

  async url(): Promise<string> {
    if (!this.server) {
      const server = new WebSocketServer({
        host: "127.0.0.1",
        port: 0,
        // Refuse the handshake itself unless the caller knows the secret path.
        verifyClient: ({ req }: { req: { url?: string } }) => req.url === `/desktop/${this.token}`,
      });
      await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
      });
      server.on("connection", (client, request) => void this.accept(client, request.url ?? ""));
      this.server = server;
    }
    const { port } = this.server.address() as AddressInfo;
    return `ws://localhost:${port}/desktop/${this.token}`;
  }

  get viewers(): number {
    return this.clients.size;
  }

  private async accept(client: WebSocket, path: string): Promise<void> {
    if (path !== `/desktop/${this.token}`) {
      client.close(1008, "Forbidden");
      return;
    }
    // Hold what the viewer sends until the upstream connection opens.
    const pending: Array<{ data: WebSocket.RawData; binary: boolean }> = [];
    let upstream: WebSocket | null = null;
    client.on("message", (data, binary) => {
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(data, { binary });
      else pending.push({ data, binary });
    });
    client.on("close", () => {
      this.clients.delete(client);
      upstream?.close();
    });
    client.on("error", () => upstream?.close());
    this.clients.add(client);
    try {
      const endpoint = await this.endpoint();
      if (client.readyState !== WebSocket.OPEN) return;
      upstream = new WebSocket(endpoint.url, ["binary"], { headers: endpoint.headers });
      upstream.on("open", () => {
        for (const item of pending.splice(0)) upstream!.send(item.data, { binary: item.binary });
      });
      upstream.on("message", (data, binary) => {
        if (client.readyState === WebSocket.OPEN) client.send(data, { binary });
      });
      upstream.on("close", () => client.close());
      upstream.on("error", () => client.close(1011, "Desktop connection failed"));
    } catch {
      client.close(1011, "Desktop unavailable");
    }
  }

  disconnectViewers(): void {
    for (const client of this.clients) client.close(1001, "Computer stopped");
  }

  async close(): Promise<void> {
    this.disconnectViewers();
    const server = this.server;
    this.server = null;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
