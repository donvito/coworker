#!/usr/bin/env node
// Command and file endpoint for hosts that can only reach the computer over
// HTTP (the Cloudflare bridge). The host must authenticate callers; this
// server trusts every request it receives.
const http = require("node:http");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const port = Number(process.env.COWORKER_AGENT_PORT || 6090);
const outputLimit = 2_000_000;

function body(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

function json(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(value));
}

function run({ command, cwd, timeoutMs, background }) {
  return new Promise((resolve) => {
    const options = { cwd: cwd || "/workspace", env: { ...process.env, DISPLAY: ":0" } };
    if (background) {
      const child = spawn("bash", ["-lc", command], { ...options, detached: true, stdio: "ignore" });
      child.on("error", () => undefined);
      child.unref();
      resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
      return;
    }
    const child = spawn("bash", ["-lc", command], { ...options, detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
    }, timeoutMs || 120_000);
    child.stdout.on("data", (chunk) => {
      if (stdout.length < outputLimit) stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < outputLimit) stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stdout, stderr: String(error.message), timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut });
    });
  });
}

http
  .createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://agent");
      if (url.pathname === "/health") return json(response, 200, { ok: true });
      if (url.pathname === "/exec" && request.method === "POST") {
        return json(response, 200, await run(JSON.parse((await body(request)).toString("utf8"))));
      }
      if (url.pathname === "/file") {
        const file = url.searchParams.get("path");
        if (!file || !path.isAbsolute(file)) return json(response, 400, { error: "An absolute path is required" });
        if (request.method === "GET") {
          const data = await fs.promises.readFile(file);
          response.writeHead(200, { "Content-Type": "application/octet-stream" });
          return response.end(data);
        }
        if (request.method === "PUT") {
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          const data = await body(request);
          await fs.promises.writeFile(file, data);
          return json(response, 200, { bytes: data.length });
        }
      }
      json(response, 404, { error: "Not found" });
    } catch (error) {
      json(response, 500, { error: String(error && error.message ? error.message : error) });
    }
  })
  .listen(port, "0.0.0.0");
