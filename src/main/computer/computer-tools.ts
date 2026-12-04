import { readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { resolveWorkspacePath } from "@main/tools/workspace-path";
import { resolveWorkspaceOutputPath } from "@main/tools/workspace-text";
import type { ComputerManager } from "./computer-manager";
import { shellQuote, workspacePath, type ComputerHandle } from "./provider";

const coordinate = z.number().int().min(0).max(8000);
const computerPath = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((value) => !value.includes("\0"), "Invalid path");
const maximumTransferBytes = 100 * 1024 * 1024;
const maximumTextBytes = 200_000;

const actionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("click"),
    x: coordinate,
    y: coordinate,
    button: z.enum(["left", "middle", "right"]).default("left"),
    count: z.number().int().min(1).max(3).default(1),
  }),
  z.object({ kind: z.literal("move"), x: coordinate, y: coordinate }),
  z.object({
    kind: z.literal("drag"),
    fromX: coordinate,
    fromY: coordinate,
    toX: coordinate,
    toY: coordinate,
  }),
  z.object({
    kind: z.literal("scroll"),
    x: coordinate,
    y: coordinate,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(30).default(3),
  }),
  z.object({ kind: z.literal("type"), text: z.string().min(1).max(5000) }),
  z.object({ kind: z.literal("key"), keys: z.array(z.string().min(1).max(40)).min(1).max(20) }),
  z.object({
    kind: z.literal("open_url"),
    url: z
      .string()
      .url()
      .refine((value) => /^https?:$/.test(new URL(value).protocol), "Only HTTP(S) URLs can be opened"),
  }),
  z.object({ kind: z.literal("wait"), seconds: z.number().min(0.1).max(30) }),
]);

export const computerToolSchemas = {
  "computer.start_session": z.object({ goal: z.string().trim().min(3).max(500) }),
  "computer.screenshot": z.object({}),
  "computer.act": z.object({ action: actionSchema }),
  "computer.execute": z.object({
    command: z.string().min(1).max(20_000),
    cwd: computerPath.optional(),
    timeoutSeconds: z.number().int().min(1).max(600).default(120),
    background: z.boolean().default(false),
  }),
  "computer.list_files": z.object({ path: computerPath.default(workspacePath) }),
  "computer.read_file": z.object({ path: computerPath }),
  "computer.write_file": z.object({ path: computerPath, content: z.string().max(2_000_000) }),
  "computer.upload_file": z.object({
    workspacePath: z.string().min(1).max(1000),
    computerPath: computerPath.optional(),
    overwrite: z.boolean().default(false),
  }),
  "computer.download_file": z.object({
    computerPath,
    workspacePath: z.string().min(1).max(1000).optional(),
  }),
} as const;

export type ComputerToolName = keyof typeof computerToolSchemas;

export function isComputerTool(name: string): name is ComputerToolName {
  return name in computerToolSchemas;
}

export interface ComputerToolContext {
  taskId: string;
  coworkerId: string;
  coworkerWorkspacePath: string;
}

interface ScreenResult {
  __coworkerRichToolResult: true;
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/png" }>;
  details: Record<string, unknown>;
  audit: Record<string, unknown>;
}

async function computerFileExists(handle: ComputerHandle, path: string): Promise<boolean> {
  // Asked directly, because directory listings are capped and would miss files in large folders.
  const result = await handle.exec(`test -e ${shellQuote(path)} || test -L ${shellQuote(path)}`, { cwd: "/", timeoutMs: 15_000 });
  return result.exitCode === 0;
}

/** Accepts an absolute path only when it already points inside the coworker's own workspace. */
async function workspaceRelativePath(workspace: string, requested: string, fallbackName: string): Promise<string> {
  if (!isAbsolute(requested)) return requested;
  for (const root of [resolve(workspace), await resolveWorkspacePath(workspace, ".")]) {
    const fromRoot = relative(root, requested);
    if (fromRoot && !fromRoot.startsWith("..") && !isAbsolute(fromRoot)) return fromRoot.split(sep).join("/");
  }
  throw new Error(
    `workspacePath must be a relative path in your own workspace, such as "${fallbackName}", not a path on the computer. Omit it to save the file as "${fallbackName}".`,
  );
}

function absolute(path: string): string {
  return posix.normalize(path.startsWith("/") ? path : posix.join(workspacePath, path));
}

async function screen(
  manager: ComputerManager,
  handle: ComputerHandle,
  details: Record<string, unknown>,
): Promise<ScreenResult> {
  const image = await handle.screenshot();
  const { resolution } = manager.state();
  const info = {
    ...details,
    screen: resolution,
    note: "Coordinates are pixels from the top-left corner of the attached screenshot.",
  };
  return {
    __coworkerRichToolResult: true,
    content: [
      { type: "text", text: JSON.stringify(info) },
      { type: "image", data: image.toString("base64"), mimeType: "image/png" },
    ],
    details: info,
    audit: { ...details, screenshotBytes: image.length },
  };
}

/** Arguments as stored in the audit log; typed text may hold sensitive values. */
export function computerAuditArguments(toolName: string, args: unknown): unknown {
  if (toolName === "computer.act") {
    const parsed = computerToolSchemas["computer.act"].safeParse(args);
    if (parsed.success && parsed.data.action.kind === "type") {
      return { action: { kind: "type", text: `[redacted ${parsed.data.action.text.length} characters]` } };
    }
  }
  if (toolName === "computer.write_file") {
    const parsed = computerToolSchemas["computer.write_file"].safeParse(args);
    if (parsed.success) return { path: parsed.data.path, content: `[${parsed.data.content.length} characters]` };
  }
  return args;
}

export async function executeComputerTool(
  manager: ComputerManager,
  toolName: ComputerToolName,
  rawArgs: unknown,
  context: ComputerToolContext,
): Promise<unknown> {
  const { taskId, coworkerId } = context;
  switch (toolName) {
    case "computer.start_session": {
      computerToolSchemas[toolName].parse(rawArgs);
      if (!manager.getSettings().enabled) {
        throw new Error("The shared computer is turned off. Ask the user to enable it in Settings → Computer.");
      }
      await manager.running();
      manager.grantTask(taskId, coworkerId);
      const state = manager.state();
      return {
        status: state.status,
        provider: state.provider,
        screen: state.resolution,
        workspace: state.workspacePath,
        capabilities: state.capabilities,
        shared: "All coworkers share this one computer, its files, and its desktop.",
      };
    }
    case "computer.screenshot": {
      computerToolSchemas[toolName].parse(rawArgs);
      return manager.desktopAction(taskId, coworkerId, (handle) => screen(manager, handle, {}));
    }
    case "computer.act": {
      const { action } = computerToolSchemas[toolName].parse(rawArgs);
      return manager.desktopAction(taskId, coworkerId, async (handle) => {
        switch (action.kind) {
          case "click":
            await handle.click(action.x, action.y, action.button, action.count);
            break;
          case "move":
            await handle.moveMouse(action.x, action.y);
            break;
          case "drag":
            await handle.drag([action.fromX, action.fromY], [action.toX, action.toY]);
            break;
          case "scroll":
            await handle.scroll(action.x, action.y, action.direction, action.amount);
            break;
          case "type":
            await handle.typeText(action.text);
            break;
          case "key":
            await handle.pressKeys(action.keys);
            break;
          case "open_url":
            await handle.openUrl(action.url);
            await new Promise((resolve) => setTimeout(resolve, 2500));
            break;
          case "wait":
            await new Promise((resolve) => setTimeout(resolve, action.seconds * 1000));
            break;
        }
        if (action.kind !== "wait" && action.kind !== "open_url") {
          await new Promise((resolve) => setTimeout(resolve, 600));
        }
        return screen(manager, handle, { performed: action.kind });
      });
    }
    case "computer.execute": {
      const args = computerToolSchemas[toolName].parse(rawArgs);
      return manager.use(taskId, coworkerId, (handle) =>
        handle.exec(args.command, {
          cwd: args.cwd ? absolute(args.cwd) : workspacePath,
          timeoutMs: args.timeoutSeconds * 1000,
          background: args.background,
        }),
      );
    }
    case "computer.list_files": {
      const args = computerToolSchemas[toolName].parse(rawArgs);
      const path = absolute(args.path);
      return manager.use(taskId, coworkerId, async (handle) => ({ path, entries: await handle.listFiles(path) }));
    }
    case "computer.read_file": {
      const args = computerToolSchemas[toolName].parse(rawArgs);
      const path = absolute(args.path);
      return manager.use(taskId, coworkerId, async (handle) => {
        const data = await handle.readFile(path);
        if (data.subarray(0, 8000).includes(0)) {
          throw new Error("This is a binary file. Use computer.download_file to copy it to your workspace.");
        }
        return {
          path,
          bytes: data.length,
          truncated: data.length > maximumTextBytes,
          content: data.subarray(0, maximumTextBytes).toString("utf8"),
        };
      });
    }
    case "computer.write_file": {
      const args = computerToolSchemas[toolName].parse(rawArgs);
      const path = absolute(args.path);
      return manager.use(taskId, coworkerId, async (handle) => {
        const data = Buffer.from(args.content, "utf8");
        await handle.writeFile(path, data);
        return { path, bytes: data.length };
      });
    }
    case "computer.upload_file": {
      const args = computerToolSchemas[toolName].parse(rawArgs);
      const source = await resolveWorkspacePath(context.coworkerWorkspacePath, args.workspacePath);
      const info = await stat(source);
      if (!info.isFile()) throw new Error("Only files can be uploaded");
      if (info.size > maximumTransferBytes) throw new Error("Files larger than 100 MB cannot be uploaded");
      const target = absolute(args.computerPath ?? posix.basename(args.workspacePath.replaceAll("\\", "/")));
      return manager.use(taskId, coworkerId, async (handle) => {
        if (!args.overwrite && (await computerFileExists(handle, target))) {
          throw new Error(
            `${target} already exists on the computer and was not replaced. computer.upload_file copies from your workspace to the computer; use computer.download_file to copy a computer file into your workspace. Pass overwrite: true only to replace it on purpose.`,
          );
        }
        await handle.writeFile(target, await readFile(source));
        return { computerPath: target, bytes: info.size };
      });
    }
    case "computer.download_file": {
      const args = computerToolSchemas[toolName].parse(rawArgs);
      const source = absolute(args.computerPath);
      const name = posix.basename(source);
      const destination = args.workspacePath
        ? await workspaceRelativePath(context.coworkerWorkspacePath, args.workspacePath, name)
        : name;
      // Saved context files change only through a reviewed text edit, and earlier files are never replaced.
      const target = await resolveWorkspaceOutputPath(context.coworkerWorkspacePath, destination);
      return manager.use(taskId, coworkerId, async (handle) => {
        const data = await handle.readFile(source);
        if (data.length > maximumTransferBytes) throw new Error("Files larger than 100 MB cannot be downloaded");
        await writeFile(target, data, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "EEXIST") throw new Error(`${destination} already exists in the workspace. Choose another workspacePath.`);
          throw error;
        });
        return { workspacePath: destination, filePath: target, bytes: data.length };
      });
    }
  }
}
