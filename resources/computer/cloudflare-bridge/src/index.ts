// Bridge between the Coworker desktop app and one Cloudflare sandbox.
// Every request must carry the shared BRIDGE_TOKEN secret.
import { DurableObject } from "cloudflare:workers";

interface Env {
	COMPUTER: DurableObjectNamespace<CoworkerComputer>;
	BRIDGE_TOKEN: string;
}

const DESKTOP_PORT = 6080;
const AGENT_PORT = 6090;
const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000;
const SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

/** A copy of the request for the sandbox, without the bridge's own credentials. */
function forSandbox(target: string, request: Request): Request {
	const inner = new Request(target, request);
	inner.headers.delete("Authorization");
	inner.headers.delete("X-Coworker-Instance");
	return inner;
}

function json(value: unknown, status = 200): Response {
	return Response.json(value, { status });
}

function sameToken(given: string, expected: string): boolean {
	const encoder = new TextEncoder();
	const a = encoder.encode(given);
	const b = encoder.encode(expected);
	if (a.length !== b.length) return false;
	let difference = 0;
	for (let index = 0; index < a.length; index += 1) difference |= a[index]! ^ b[index]!;
	return difference === 0;
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		if (!env.BRIDGE_TOKEN) return json({ error: "Set the BRIDGE_TOKEN secret" }, 500);
		const header = request.headers.get("Authorization") ?? "";
		if (!header.startsWith("Bearer ") || !sameToken(header.slice(7), env.BRIDGE_TOKEN)) {
			return json({ error: "Unauthorized" }, 401);
		}
		const instance = request.headers.get("X-Coworker-Instance") ?? "default";
		if (!/^[a-z0-9-]{1,64}$/.test(instance)) return json({ error: "Invalid instance" }, 400);
		return env.COMPUTER.get(env.COMPUTER.idFromName(instance)).fetch(request);
	},
};

export class CoworkerComputer extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		const container = ctx.container;
		if (container?.running) {
			void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS));
		}
	}

	private get container(): Container {
		const container = this.ctx.container;
		if (!container) throw new Error("No container is configured");
		return container;
	}

	private async waitForAgent(): Promise<boolean> {
		const deadline = Date.now() + 90_000;
		while (Date.now() < deadline) {
			try {
				const response = await this.container
					.getTcpPort(AGENT_PORT)
					.fetch("http://container/health", { signal: AbortSignal.timeout(2_000) });
				await response.body?.cancel();
				if (response.ok) return true;
			} catch {
				// The desktop is still starting.
			}
			await scheduler.wait(500);
		}
		return false;
	}

	private async start(resolution: string): Promise<Response> {
		const container = this.container;
		if (!container.running) {
			const snapshot = await this.ctx.storage.get<ContainerSnapshot>("snapshot");
			const env = { RESOLUTION: resolution, COWORKER_AGENT: "1" };
			container.start(
				snapshot
					? { containerSnapshot: snapshot, enableInternet: true, env }
					: { image: container.images.base, enableInternet: true, env },
			);
			await container.setInactivityTimeout(INACTIVITY_TIMEOUT_MS);
		}
		// Cloudflare may stop an idle sandbox without telling us, so save its files regularly.
		await this.ctx.storage.setAlarm(Date.now() + SNAPSHOT_INTERVAL_MS);
		if (!(await this.waitForAgent())) return json({ error: "The desktop did not start in time" }, 504);
		return json({ ok: true, running: true });
	}

	/** Bumped on deletion so a snapshot that was already being taken is not written back. */
	private generation = 0;
	private lastUsedSaved = 0;
	private lastUsed = 0;

	private async saveSnapshot(): Promise<void> {
		const generation = this.generation;
		const snapshot = await this.container.snapshotContainer({ name: "coworker-computer" });
		if (generation !== this.generation) return;
		await this.ctx.storage.put("snapshot", snapshot);
	}

	/** Record that the app used the computer; kept in storage because this object can be reloaded. */
	private async used(): Promise<void> {
		const now = Date.now();
		this.lastUsed = now;
		if (now - this.lastUsedSaved < 60_000) return;
		this.lastUsedSaved = now;
		await this.ctx.storage.put("lastUsed", now);
	}

	async alarm(): Promise<void> {
		if (!this.container.running) return;
		const lastUsed = (await this.ctx.storage.get<number>("lastUsed")) ?? 0;
		if (Date.now() - lastUsed >= INACTIVITY_TIMEOUT_MS) {
			// Nobody has used the computer: save its files, then stop paying for it.
			const checked = Date.now();
			await this.saveSnapshot();
			// The app may have come back while the snapshot was being taken.
			if (this.lastUsed < checked) {
				await this.container.destroy();
				return;
			}
		} else {
			await this.saveSnapshot().catch(() => undefined);
		}
		await this.ctx.storage.setAlarm(Date.now() + SNAPSHOT_INTERVAL_MS);
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname !== "/destroy") await this.used();
		try {
			switch (url.pathname) {
				case "/health":
					return json({
						ok: true,
						running: this.container.running,
						saved: (await this.ctx.storage.get("snapshot")) !== undefined,
					});
				case "/start": {
					const body = (await request.json().catch(() => ({}))) as { resolution?: string };
					const resolution = /^\d{3,4}x\d{3,4}$/.test(body.resolution ?? "") ? body.resolution! : "1280x800";
					return await this.start(resolution);
				}
				case "/stop": {
					// Memory and processes are lost; the filesystem is kept as a snapshot.
					if (this.container.running) {
						await this.saveSnapshot();
						await this.container.destroy();
					}
					return json({ ok: true, running: false });
				}
				case "/destroy":
					this.generation += 1;
					await this.ctx.storage.deleteAlarm();
					if (this.container.running) await this.container.destroy();
					await this.ctx.storage.delete("snapshot");
					return json({ ok: true, running: false });
			}
			if (!this.container.running) return json({ error: "The computer is not running" }, 409);
			if (url.pathname === "/desktop") {
				return await this.container
					.getTcpPort(DESKTOP_PORT)
					.fetch(forSandbox("http://container/websockify", request));
			}
			if (url.pathname.startsWith("/agent/")) {
				const target = `http://container${url.pathname.slice("/agent".length)}${url.search}`;
				return await this.container.getTcpPort(AGENT_PORT).fetch(forSandbox(target, request));
			}
			return json({ error: "Not found" }, 404);
		} catch (error) {
			return json({ error: error instanceof Error ? error.message : String(error) }, 502);
		}
	}
}
