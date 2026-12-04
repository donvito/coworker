import { scriptRequestSchema } from "@shared/files";
import { fileRoots, resolveFile } from "./file-access";
import { runSkillScript } from "@main/integrations/skill-script-runner";
import { writeGrantedText, saveNewFile, outputRoot } from "./file-output";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import { basename, posix, relative } from "node:path";
import { z } from "zod";
import type {
  Approval,
  Coworker,
  CreateScheduleInput,
  Schedule,
  Task,
  ToolCall,
  ToolPolicy,
  WebSearchProvider,
} from "@shared/contracts";
import { describeCronExpression } from "@shared/schedule-frequency";
import { formatClockDateTime } from "@shared/time";
import { getToolCatalogEntry } from "@shared/tool-catalog";
import type { CoworkerDatabase } from "@main/db/database";
import {
  createDocument,
  type DocumentFormat,
} from "@main/integrations/documents";
import type { CredentialStore } from "@main/security/credential-store";
import { readDocumentText } from "@main/integrations/document-text";
import { createEmailDraft, sendEmail, type EmailPayload } from "@main/integrations/email";
import { sendCoworkerTelegramMessage } from "@main/integrations/telegram-send";
import { sendCoworkerDiscordMessage } from "@main/integrations/discord-send";
import { resolveMessagingIntegration, resolvedMessagingThread } from "@main/integrations/integration-selection";
import { requestContextForTask } from "@shared/request-context";
import { resolveSharedFolderPath } from "./shared-folders";
import { resolveWorkspacePath } from "./workspace-path";
import type { ComputerManager } from "@main/computer/computer-manager";
import {
  computerAuditArguments,
  computerToolSchemas,
  executeComputerTool,
  isComputerTool,
} from "@main/computer/computer-tools";
import { editWorkspaceText, prepareWorkspaceTextMutation, readWorkspaceText, writeWorkspaceText } from "./workspace-text";
import { validateWorkspaceTextApprovalEdit, workspaceTextApproval } from "@shared/workspace-text-approval";
import { searchWeb } from "@main/integrations/web-search";
import {
  attachImagesToolName,
  imageReferencesFromToolResult,
  maxMessageImages,
  messageImagesFromToolResult,
  resolveMessageImages,
} from "@shared/message-images";
import { skillEnablesTool } from "@shared/skill-capabilities";
import type { PeerMessaging } from "@main/app/peer-messaging";
import {
  BrowserAutomationService,
  isBrowserRichToolResult,
} from "@main/integrations/browser-automation";

const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

const browserUrlSchema = z
  .string()
  .url()
  .max(4_000)
  .refine((value) => ["http:", "https:"].includes(new URL(value).protocol), {
    message: "Browser URLs must use HTTP or HTTPS",
  });

const browserLocatorSchema = z.discriminatedUnion("by", [
  z.object({
    by: z.literal("role"),
    role: z.string().trim().min(1).max(80),
    name: z.string().max(500).optional(),
    exact: z.boolean().optional(),
  }),
  z.object({
    by: z.enum(["label", "text", "placeholder", "testId", "css"]),
    value: z.string().min(1).max(1_000),
    exact: z.boolean().optional(),
  }),
]);

const browserActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("navigate"), url: browserUrlSchema }),
  z.object({ kind: z.enum(["back", "forward", "reload", "closePage"]) }),
  z.object({
    kind: z.literal("click"),
    target: browserLocatorSchema,
    expectDownload: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("fill"),
    target: browserLocatorSchema,
    value: z.string().max(100_000),
  }),
  z.object({
    kind: z.literal("press"),
    target: browserLocatorSchema,
    key: z.string().trim().min(1).max(100),
  }),
  z.object({
    kind: z.literal("select"),
    target: browserLocatorSchema,
    values: z.array(z.string().max(1_000)).min(1).max(100),
  }),
  z.object({
    kind: z.enum(["check", "uncheck", "hover"]),
    target: browserLocatorSchema,
  }),
  z.object({ kind: z.literal("scroll"), deltaY: z.number().int().min(-20_000).max(20_000) }),
  z.object({ kind: z.literal("wait"), milliseconds: z.number().int().min(0).max(5_000) }),
  z.object({
    kind: z.literal("upload"),
    target: browserLocatorSchema,
    paths: z.array(z.string().min(1).max(2_000)).min(1).max(10),
  }),
]);

const schemas = {
  ...computerToolSchemas,
  "skills.run": scriptRequestSchema,
  "files.roots": z.object({}),
  "coworkers.list": z.object({}),
  "coworkers.send_message": z.object({
    coworker: z.string().trim().min(1).max(128),
    message: z.string().trim().min(1).max(8_000),
    expectReply: z.boolean().default(true),
  }),
  "coworkers.activity": z.object({
    coworker: z.string().trim().min(1).max(128).optional(),
    sinceHours: z.number().int().min(1).max(168).default(24),
  }),
  "skills.read": z.object({
    name: z.string().trim().min(1).max(64),
    path: z.string().trim().min(1).max(500).optional(),
  }),
  "web.search": z.object({
    query: z.string().trim().min(1).max(2_000),
    limit: z.number().int().min(1).max(10).default(5),
    provider: z.enum(["tavily", "exa", "firecrawl", "serpapi"]).optional(),
    includeImages: z.boolean().optional(),
  }),
  [attachImagesToolName]: z.object({
    images: z
      .array(
        z.object({
          url: z.string().trim().min(1).max(2_000),
          alt: z.string().trim().min(1).max(200),
        }),
      )
      .min(1)
      .max(maxMessageImages),
  }),
  "browser.start_session": z.object({
    goal: z.string().trim().min(1).max(1_000),
    startUrl: browserUrlSchema.optional(),
  }),
  "browser.inspect": z.object({ pageId: z.string().uuid().optional() }),
  "browser.act": z.object({
    pageId: z.string().uuid().optional(),
    action: browserActionSchema,
  }),
  "browser.close": z.object({}),
  "files.list": z.object({ root: z.string().optional(), path: z.string().min(1).max(2_000).default(".") }),
  "files.read": z.object({ root: z.string().optional(), path: z.string().min(1).max(2_000) }),
  "files.write": z.object({
    root: z.string().optional(),
    path: z.string().min(1).max(2_000),
    content: z.string().max(5_000_000),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }),
  "files.edit": z.object({
    path: z.string().min(1).max(2_000),
    oldText: z.string().max(5_000_000),
    newText: z.string().max(5_000_000),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  "folders.list": z.object({
    folder: z.string().trim().min(1).max(200).optional(),
    path: z.string().min(1).max(2_000).default("."),
  }),
  "folders.read": z.object({
    folder: z.string().trim().min(1).max(200),
    path: z.string().min(1).max(2_000),
  }),
  "invoice.create": z.object({
    root: z.string().optional(),
    client: z.string().trim().min(1).max(240),
    recipientEmail: z.string().email().optional(),
    lineItems: z
      .array(
        z.object({
          description: z.string().trim().min(1).max(500),
          quantity: z.number().positive().max(1_000_000),
          rate: z.number().nonnegative().max(100_000_000),
        }),
      )
      .min(1)
      .max(200),
    dueDays: z.number().int().min(0).max(365).default(14),
    currency: z.string().trim().length(3).default("USD"),
    format: z.enum(["pdf", "docx", "markdown", "txt"]),
  }),
  "documents.export": z
    .object({
      root: z.string().optional(),
      sourcePath: z.string().min(1).max(2_000).optional(),
      name: z.string().trim().min(1).max(240).optional(),
      content: z.string().max(5_000_000).optional(),
      formats: z
        .array(
          z
            .string()
            .toLowerCase()
            .pipe(z.enum(["pdf", "docx", "xlsx", "csv", "pptx"])),
        )
        .min(1)
        .max(5)
        .refine((formats) => new Set(formats).size === formats.length, "Formats must be unique"),
    })
    .superRefine((value, context) => {
      const hasSource = value.sourcePath !== undefined;
      const hasContent = value.content !== undefined || value.name !== undefined;
      if (hasSource === hasContent) {
        context.addIssue({
          code: "custom",
          message: "Provide either sourcePath or both name and content",
        });
      } else if (hasContent && (value.name === undefined || value.content === undefined)) {
        context.addIssue({
          code: "custom",
          message: "Direct document creation requires both name and content",
        });
      }
    }),
  "email.create_draft": z.object({
    to: z.union([z.string().email(), z.array(z.string().email()).min(1).max(50)]),
    subject: z.string().trim().min(1).max(500),
    body: z.string().max(1_000_000),
    attachments: z.array(z.string().min(1).max(2_000)).max(25).optional(),
  }),
  "schedules.create": z
    .object({
      name: z.string().trim().min(1).max(160),
      scheduleType: z.enum(["cron", "once"]),
      cronExpression: z.string().trim().min(1).max(160).optional(),
      runAt: z.string().datetime({ offset: true }).optional(),
      timezone: z.string().trim().min(1).max(120).default(localTimezone),
      taskTemplate: z.object({
        title: z.string().trim().min(1).max(240),
        input: z.string().trim().min(1).max(100_000),
        priority: z.number().int().min(-100).max(100).optional(),
      }),
      enabled: z.boolean().default(true),
    })
    .superRefine((value, context) => {
      if (value.scheduleType === "cron" && !value.cronExpression) {
        context.addIssue({
          code: "custom",
          message: "A cron expression is required for recurring schedules",
          path: ["cronExpression"],
        });
      }
      if (value.scheduleType === "once" && !value.runAt) {
        context.addIssue({
          code: "custom",
          message: "A run time is required for one-time schedules",
          path: ["runAt"],
        });
      }
    }),
  "email.send": z.object({
    to: z.union([z.string().email(), z.array(z.string().email()).min(1).max(50)]),
    subject: z.string().trim().min(1).max(500),
    body: z.string().max(1_000_000),
    attachments: z.array(z.string().min(1).max(2_000)).max(25).optional(),
  }),
  "telegram.send": z.object({
    message: z.string().trim().min(1).max(100_000),
    attachments: z.array(z.string().min(1).max(2_000)).max(10).optional(),
    integrationId: z.string().trim().min(1).max(100).optional(),
    integrationName: z.string().max(200).optional(),
    integrationDestination: z.string().max(300).optional(),
    integrationBinding: z.record(z.string(), z.unknown()).optional(),
  }),
  "discord.send": z.object({
    message: z.string().trim().min(1).max(100_000),
    attachments: z.array(z.string().min(1).max(2_000)).max(10).optional(),
    integrationId: z.string().trim().min(1).max(100).optional(),
    integrationName: z.string().max(200).optional(),
    integrationDestination: z.string().max(300).optional(),
    integrationBinding: z.record(z.string(), z.unknown()).optional(),
  }),
} as const;

export type ToolGatewayResult =
  | { kind: "completed"; toolCall: ToolCall; result: unknown }
  | { kind: "approval"; toolCall: ToolCall; approval: Approval }
  | { kind: "denied"; toolCall: ToolCall; reason: string };

export interface ToolGatewayActions {
  createSchedule?: (input: CreateScheduleInput) => Schedule;
  browser?: BrowserAutomationService;
  computer?: ComputerManager;
  peers?: PeerMessaging;
}

function normalizeEmailPayload(input: z.infer<(typeof schemas)["email.send"]>): EmailPayload {
  return {
    to: Array.isArray(input.to) ? input.to : [input.to],
    subject: input.subject,
    body: input.body,
    attachments: input.attachments,
  };
}

function policyFor(coworker: Coworker, toolName: string): ToolPolicy {
  const metadata = getToolCatalogEntry(toolName);
  return coworker.policies[toolName] ?? metadata?.defaultPolicy ?? "denied";
}

function approvalSummary(toolName: string, args: unknown): string {
  const textProposal = workspaceTextApproval({ actionType: toolName, proposedPayload: args });
  if (textProposal) return textProposal.title;
  if (toolName === "browser.start_session") {
    const parsed = schemas["browser.start_session"].safeParse(args);
    if (parsed.success) {
      const origin = parsed.data.startUrl ? ` at ${new URL(parsed.data.startUrl).origin}` : "";
      return `Allow browser control${origin} for “${parsed.data.goal}”`;
    }
  }
  if (toolName === "computer.start_session") {
    const parsed = schemas["computer.start_session"].safeParse(args);
    if (parsed.success) return `Allow use of the shared computer for “${parsed.data.goal}”`;
  }
  if (toolName === "email.send") {
    const parsed = schemas["email.send"].safeParse(args);
    if (parsed.success) {
      const recipients = Array.isArray(parsed.data.to) ? parsed.data.to.join(", ") : parsed.data.to;
      return `Send “${parsed.data.subject}” to ${recipients}`;
    }
  }
  if (toolName === "telegram.send") {
    const parsed = schemas["telegram.send"].safeParse(args);
    if (parsed.success) {
      const preview =
        parsed.data.message.length > 80
          ? `${parsed.data.message.slice(0, 77)}…`
          : parsed.data.message;
      const files = parsed.data.attachments?.length
        ? ` · ${parsed.data.attachments.map((path) => path.split("/").at(-1)).join(", ")}`
        : "";
      const destination = parsed.data.integrationName ? ` via ${parsed.data.integrationName} (${parsed.data.integrationDestination})` : "";
      return `Send Telegram message “${preview}”${destination}${files}`;
    }
  }
  if (toolName === "discord.send") {
    const parsed = schemas["discord.send"].safeParse(args);
    if (parsed.success) {
      const preview =
        parsed.data.message.length > 80
          ? `${parsed.data.message.slice(0, 77)}…`
          : parsed.data.message;
      const files = parsed.data.attachments?.length
        ? ` · ${parsed.data.attachments.map((path) => path.split("/").at(-1)).join(", ")}`
        : "";
      const destination = parsed.data.integrationName ? ` via ${parsed.data.integrationName} (${parsed.data.integrationDestination})` : "";
      return `Send Discord message “${preview}”${destination}${files}`;
    }
  }
  if (toolName === "schedules.create") {
    const parsed = schemas["schedules.create"].safeParse(args);
    if (parsed.success) {
      const timing =
        parsed.data.scheduleType === "cron"
          ? `${describeCronExpression(parsed.data.cronExpression ?? null)} (${parsed.data.timezone})`
          : formatClockDateTime(parsed.data.runAt!);
      return `Create schedule “${parsed.data.name}” · ${timing}`;
    }
  }
  return `Allow ${toolName}`;
}

function auditArguments(toolName: string, args: unknown): unknown {
  if (toolName.startsWith("computer.")) return computerAuditArguments(toolName, args);
  if (toolName !== "browser.act") return args;
  const parsed = schemas["browser.act"].safeParse(args);
  if (!parsed.success || parsed.data.action.kind !== "fill") return args;
  return {
    ...parsed.data,
    action: {
      ...parsed.data.action,
      value: `[redacted ${parsed.data.action.value.length} characters]`,
    },
  };
}

function formatMoney(value: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(value);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export class ToolGateway {
  constructor(
    private readonly database: CoworkerDatabase,
    private readonly credentials: CredentialStore,
    private readonly outboxPath: string,
    private readonly actions: ToolGatewayActions = {},
    private readonly options: {
      dataPath?: string;
      telegramFetch?: typeof fetch;
      discordFetch?: typeof fetch;
    } = {},
  ) {}

  validateArguments(toolName: string, argumentsValue: unknown): unknown {
    const schema = schemas[toolName as keyof typeof schemas];
    if (!schema) throw new Error(`Unknown or uncontrolled tool: ${toolName}`);
    return schema.parse(argumentsValue);
  }

  private preserveMessagingApprovalTarget(approval: Approval, args: unknown): unknown {
    if (approval.actionType === "telegram.send" || approval.actionType === "discord.send") {
      const original = schemas[approval.actionType].parse(approval.proposedPayload);
      const edited = schemas[approval.actionType].parse(args);
      const keys = ["integrationId", "integrationName", "integrationDestination", "integrationBinding"] as const;
      for (const key of keys) {
        if (edited[key] !== undefined && stableJson(edited[key]) !== stableJson(original[key])) {
          throw new Error("The approved bot destination cannot be changed. Request a new approval.");
        }
      }
      args = { ...edited, integrationId: original.integrationId, integrationName: original.integrationName,
        integrationDestination: original.integrationDestination, integrationBinding: original.integrationBinding };
    }
    return args;
  }

  async validateApprovalPayload(approval: Approval, payload: unknown): Promise<unknown> {
    const args = this.preserveMessagingApprovalTarget(approval, this.validateArguments(approval.actionType, payload));
    validateWorkspaceTextApprovalEdit(approval, args);
    if ((approval.actionType === "files.write" || approval.actionType === "files.edit") && !(approval.actionType === "files.write" && (args as {root?: string}).root && (args as {root?: string}).root !== "workspace")) {
      const mutation = approval.actionType === "files.write" ? schemas["files.write"].parse(args) : schemas["files.edit"].parse(args);
      await prepareWorkspaceTextMutation(this.database.getCoworker(approval.coworkerId).workspacePath, mutation);
    }
    return args;
  }

  async request(input: {
    task: Task;
    coworker: Coworker;
    toolCallId: string;
    toolName: string;
    arguments: unknown;
  }): Promise<ToolGatewayResult> {
    const metadata = getToolCatalogEntry(input.toolName);
    const operationHash = createHash("sha256")
      .update(`${input.toolName}\0${stableJson(input.arguments)}`)
      .digest("hex")
      .slice(0, 24);
    const storedToolCallId = createHash("sha256")
      .update(`${input.task.id}\0${input.toolCallId}`)
      .digest("hex");
    const idempotencyKey = metadata?.volatile || metadata?.idempotency === "call"
      ? `${input.task.id}:${operationHash}:${storedToolCallId}`
      : `${input.task.id}:${operationHash}`;
    const toolCall = this.database.createToolCall({
      id: storedToolCallId,
      taskId: input.task.id,
      coworkerId: input.coworker.id,
      toolName: input.toolName,
      arguments: auditArguments(input.toolName, input.arguments),
      idempotencyKey,
    });

    const coworkerSkills = this.database.listCoworkerSkills(input.coworker.id);
    const skillNames = new Set(coworkerSkills.map((skill) => skill.name));
    const enabledBySkill =
      (["skills.read", "skills.run"].includes(input.toolName) && skillNames.size > 0) ||
      skillEnablesTool(coworkerSkills, input.toolName);
    // Shared-folder tools are granted by the user configuring folders, not by
    // the generic tool toggles: the folder grant is the permission.
    const enabledByFolderGrant =
      ["folders.list", "folders.read"].includes(input.toolName) &&
      input.coworker.sharedFolders.length > 0;
    if (
      !metadata ||
      (!enabledBySkill &&
        !enabledByFolderGrant &&
        !input.coworker.enabledTools.includes(input.toolName))
    ) {
      const reason = `${input.toolName} is not enabled for ${input.coworker.name}`;
      return {
        kind: "denied",
        toolCall: this.database.updateToolCall(toolCall.id, "DENIED", { error: reason }),
        reason,
      };
    }

    const schema = schemas[input.toolName as keyof typeof schemas];
    const parsed = schema?.safeParse(input.arguments);
    if (!parsed?.success) {
      const reason = parsed
        ? `Invalid ${input.toolName} arguments: ${parsed.error.issues[0]?.message ?? "validation failed"}`
        : `Unknown or uncontrolled tool: ${input.toolName}`;
      return {
        kind: "denied",
        toolCall: this.database.updateToolCall(toolCall.id, "DENIED", { error: reason }),
        reason,
      };
    }
    let validatedArguments = parsed.data;
    const policy = policyFor(input.coworker, input.toolName);
    if (policy === "denied") {
      const reason = `${input.toolName} is denied by policy`;
      return { kind: "denied", toolCall: this.database.updateToolCall(toolCall.id, "DENIED", { error: reason }), reason };
    }

    // Resolve the destination before an approval is created so the approved
    // payload records exactly which connection the user saw. Execution
    // resolves it again, preventing a stale or edited payload from bypassing
    // ownership and pairing checks.
    if (input.toolName === "telegram.send" || input.toolName === "discord.send") {
      const provider = input.toolName === "telegram.send" ? "telegram" : "discord";
      const context = requestContextForTask(input.task);
      const messagingArgs = validatedArguments as { integrationId?: string };
      let selected;
      try {
        selected = resolveMessagingIntegration({
        database: this.database,
        provider,
        coworkerId: input.coworker.id,
        requestedIntegrationId: messagingArgs.integrationId,
        conversationId: input.task.threadId,
        originatingIntegrationId: context.channel === provider ? context.originatingIntegrationId : undefined,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return { kind: "denied", toolCall: this.database.updateToolCall(toolCall.id, "DENIED", { error: reason }), reason };
      }
      validatedArguments = { ...schemas[input.toolName].parse(validatedArguments), integrationId: selected.id, integrationName: selected.name, integrationDestination: selected.destination, integrationBinding: { ...selected.binding, resolvedThreadId: resolvedMessagingThread(provider, selected.integration, input.task.threadId) } } as typeof validatedArguments;
    }

    // Replaying a completed call returns its existing result even if a later
    // user edit has made that call's original revision stale.
    if (!metadata.volatile && this.database.getSideEffect(toolCall.idempotencyKey)?.status === "COMPLETED") {
      const result = await this.execute(toolCall, input.coworker, validatedArguments);
      return { kind: "completed", toolCall: this.database.getToolCall(toolCall.id), result };
    }
    let requiresContextApproval = false;
    if ((input.toolName === "files.write" || input.toolName === "files.edit") && !(input.toolName === "files.write" && (validatedArguments as { root?: string }).root && (validatedArguments as { root?: string }).root !== "workspace")) {
      try {
        const mutation = input.toolName === "files.write" ? schemas["files.write"].parse(validatedArguments) : schemas["files.edit"].parse(validatedArguments);
        const prepared = await prepareWorkspaceTextMutation(input.coworker.workspacePath, mutation);
        validatedArguments = { ...mutation, path: prepared.path };
        requiresContextApproval = prepared.requiresApproval;
      } catch (error) {
        this.database.updateToolCall(toolCall.id, "FAILED", { error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    }
    if (policy === "approval" || requiresContextApproval) {
      const approval = this.database.createApproval({
        taskId: input.task.id,
        coworkerId: input.coworker.id,
        toolCallId: toolCall.id,
        actionType: input.toolName,
        summary: approvalSummary(input.toolName, validatedArguments),
        proposedPayload: validatedArguments,
        riskLevel: metadata.risk,
      });
      return {
        kind: "approval",
        toolCall: this.database.getToolCall(toolCall.id),
        approval,
      };
    }

    const result = await this.execute(toolCall, input.coworker, validatedArguments);
    return { kind: "completed", toolCall: this.database.getToolCall(toolCall.id), result };
  }

  async executeApproval(
    approval: Approval,
    coworker: Coworker,
  ): Promise<{ approved: boolean; result: unknown }> {
    if (approval.status === "REJECTED") {
      return { approved: false, result: { rejected: true, reason: "The user rejected this action" } };
    }
    if (!["APPROVED", "EDITED"].includes(approval.status)) {
      throw new Error("The approval is not ready to execute");
    }
    const toolCall = this.database.getToolCall(approval.toolCallId);
    let args =
      approval.status === "EDITED" && approval.decidedPayload !== null
        ? approval.decidedPayload
        : approval.proposedPayload;
    args = this.preserveMessagingApprovalTarget(approval, args);
    validateWorkspaceTextApprovalEdit(approval, args);
    const proposal = workspaceTextApproval(approval);
    const result = await this.execute(toolCall, coworker, args, proposal?.requiresApproval ? proposal.path : null);
    return { approved: true, result };
  }

  private async execute(toolCall: ToolCall, coworker: Coworker, args: unknown, approvedContextPath: string | null = null): Promise<unknown> {
    const metadata = getToolCatalogEntry(toolCall.toolName);
    const volatile = metadata?.volatile === true;
    const cached = volatile ? null : this.database.getSideEffect(toolCall.idempotencyKey);
    if (cached?.status === "COMPLETED") {
      this.database.updateToolCall(toolCall.id, "COMPLETED", cached.result);
      return cached.result;
    }

    this.database.updateToolCall(toolCall.id, "RUNNING");
    if (!volatile) this.database.startSideEffect(toolCall.idempotencyKey, toolCall.id);
    try {
      const result = await this.executeUnchecked(toolCall, coworker, args, approvedContextPath);
      const auditResult = isBrowserRichToolResult(result) ? result.audit : result;
      if (!volatile) {
        this.database.finishSideEffect(toolCall.idempotencyKey, "COMPLETED", auditResult);
      }
      this.database.updateToolCall(toolCall.id, "COMPLETED", auditResult);
      this.database.addActivity({
        coworkerId: coworker.id,
        taskId: toolCall.taskId,
        type: "tool.completed",
        summary: `${coworker.name} used ${toolCall.toolName}`,
        metadata: { toolCallId: toolCall.id },
      });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!volatile) {
        this.database.finishSideEffect(toolCall.idempotencyKey, "FAILED", { error: message });
      }
      this.database.updateToolCall(toolCall.id, "FAILED", { error: message });
      throw error;
    }
  }

  private async executeUnchecked(
    toolCall: ToolCall,
    coworker: Coworker,
    rawArgs: unknown,
    approvedContextPath: string | null,
  ): Promise<unknown> {
    coworker = this.database.getCoworker(coworker.id);
    switch (toolCall.toolName) {
      case "files.roots": return { roots: fileRoots(coworker) };
      case "skills.run": return runSkillScript(this.database, this.options.dataPath ?? "", coworker.id, schemas["skills.run"].parse(rawArgs), toolCall.taskId);
      case "skills.read": {
        const args = schemas["skills.read"].parse(rawArgs);
        const skill = this.database
          .listCoworkerSkills(coworker.id)
          .find((candidate) => candidate.name === args.name);
        if (!skill) throw new Error(`${args.name} is not enabled for ${coworker.name}`);
        if (args.path) {
          const resourcePath = args.path.replaceAll("\\", "/");
          if (
            resourcePath.startsWith("/") ||
            resourcePath.split("/").some((part) => !part || part === "." || part === "..")
          ) {
            throw new Error("Skill resource path must stay inside the skill package");
          }
          const resource = this.database.getSkillResource(skill.id, resourcePath);
          if (!resource) throw new Error(`Skill resource ${resourcePath} was not found`);
          const readable =
            resource.mimeType.startsWith("text/") ||
            ["application/json", "application/yaml"].includes(resource.mimeType);
          if (!readable) {
            return {
              name: skill.name,
              path: resource.path,
              mimeType: resource.mimeType,
              size: resource.content.byteLength,
              binary: true,
              message: "Binary resource is stored in the package but cannot be loaded as prompt text.",
            };
          }
          return {
            name: skill.name,
            path: resource.path,
            mimeType: resource.mimeType,
            content: Buffer.from(resource.content).toString("utf8"),
          };
        }
        return {
          name: skill.name,
          description: skill.description,
          content: skill.content,
          sourceUrl: skill.sourceUrl,
          resources: this.database.listSkillResources(skill.id),
        };
      }
      case "coworkers.list": {
        schemas["coworkers.list"].parse(rawArgs);
        if (!this.actions.peers) throw new Error("Coworker messaging is unavailable");
        return { coworkers: this.actions.peers.roster(coworker.id) };
      }
      case "coworkers.send_message": {
        const args = schemas["coworkers.send_message"].parse(rawArgs);
        if (!this.actions.peers) throw new Error("Coworker messaging is unavailable");
        const task = this.database.getTask(toolCall.taskId);
        const to = this.actions.peers.resolveTarget(args.coworker, coworker.id);
        const sent = this.actions.peers.send({
          from: coworker,
          to,
          content: args.message,
          originThreadId: task.threadId,
          originTaskId: task.id,
          expectReply: args.expectReply,
        });
        return {
          delivered: true,
          to: { id: to.id, name: to.name },
          expectReply: args.expectReply,
          depth: sent.depth,
          note: args.expectReply
            ? `${to.name} will work on it in their own conversation; their result arrives later as a follow-up in this conversation.`
            : `${to.name} will work on it in their own conversation; no reply will be sent back to you.`,
        };
      }
      case "coworkers.activity": {
        const args = schemas["coworkers.activity"].parse(rawArgs);
        if (!this.actions.peers) throw new Error("Coworker messaging is unavailable");
        const target = args.coworker
          ? this.actions.peers.resolveTarget(args.coworker, coworker.id)
          : undefined;
        return this.actions.peers.activity({
          excludeCoworkerId: coworker.id,
          coworkerId: target?.id,
          sinceHours: args.sinceHours,
        });
      }
      case "web.search": {
        const args = schemas["web.search"].parse(rawArgs);
        return searchWeb({
          credentials: this.credentials,
          query: args.query,
          limit: args.limit,
          preferredProvider: args.provider as WebSearchProvider | undefined,
          includeImages: args.includeImages,
        });
      }
      case attachImagesToolName: {
        const args = schemas[attachImagesToolName].parse(rawArgs);
        // Only images a controlled tool already returned in this task may be
        // shown, so page text or a model cannot make the app load a URL of
        // its own construction.
        const taskCalls = this.database
          .listToolCalls(toolCall.taskId)
          .filter((call) => call.status === "COMPLETED");
        const references = taskCalls
          .filter((call) => call.toolName !== attachImagesToolName)
          .flatMap((call) => imageReferencesFromToolResult(call.result));
        // Refs keep counting across attachment calls so each stays unique in the task.
        const previouslyAttached = taskCalls
          .filter((call) => call.toolName === attachImagesToolName)
          .reduce((total, call) => total + messageImagesFromToolResult(call.result).length, 0);
        if (references.length === 0) {
          throw new Error(
            "No image was attached. No tool has returned images in this task. Request them first, for example web.search with includeImages set to true, then pass url values from that result's images list.",
          );
        }
        const { images, rejected } = resolveMessageImages(
          args.images,
          references,
          previouslyAttached,
        );
        if (images.length === 0) {
          throw new Error(`No image was attached. ${rejected[0]?.reason ?? "Use a url value from a tool result's images list."}`);
        }
        return {
          attached: images.length,
          images,
          ...(rejected.length > 0 ? { rejected } : {}),
          note: "To show a photo beside the item it belongs to, write ![short caption](ref) at that spot in your reply, using the image's ref, for example in a Photo column of a table. Write several refs of the same item side by side, separated only by spaces, to show them as that item's photos. Images you do not place this way are shown above the reply. Never write image URLs in the reply.",
        };
      }
      case "browser.start_session": {
        const args = schemas["browser.start_session"].parse(rawArgs);
        if (!this.actions.browser) throw new Error("Browser control is unavailable");
        return this.actions.browser.startSession({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          startUrl: args.startUrl,
        });
      }
      case "browser.inspect": {
        const args = schemas["browser.inspect"].parse(rawArgs);
        if (!this.actions.browser) throw new Error("Browser control is unavailable");
        return this.actions.browser.inspect({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          pageId: args.pageId,
        });
      }
      case "browser.act": {
        const args = schemas["browser.act"].parse(rawArgs);
        if (!this.actions.browser) throw new Error("Browser control is unavailable");
        const result = await this.actions.browser.act({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          workspacePath: coworker.workspacePath,
          pageId: args.pageId,
          action: args.action,
        });
        if (result.details.download) {
          const path = await resolveWorkspacePath(
            coworker.workspacePath,
            result.details.download.path,
          );
          const artifact = this.database.createArtifact({
            taskId: toolCall.taskId,
            coworkerId: coworker.id,
            name: posix.basename(result.details.download.path),
            mimeType: "application/octet-stream",
            filePath: path,
          });
          result.details.download.artifactId = artifact.id;
          if (result.audit.download) result.audit.download.artifactId = artifact.id;
          result.content[0] = { type: "text", text: JSON.stringify(result.details) };
        }
        return result;
      }
      case "browser.close": {
        schemas["browser.close"].parse(rawArgs);
        if (!this.actions.browser) throw new Error("Browser control is unavailable");
        await this.actions.browser.closeForTask(toolCall.taskId, coworker.id);
        return { closed: true };
      }
      case "files.list": {
        const args = schemas["files.list"].parse(rawArgs);
        const path = await resolveFile(coworker, { root: args.root ?? "workspace", path: args.path }, this.options.dataPath ?? "");
        const entries = await readdir(path, { withFileTypes: true });
        return {
          path: args.path,
          entries: entries.map((entry) => ({
            name: entry.name,
            type: entry.isDirectory() ? "directory" : "file",
          })),
        };
      }
      case "files.read": {
        const args = schemas["files.read"].parse(rawArgs);
        if (args.root && args.root !== "workspace") {
          const path = await resolveFile(coworker, { root: args.root, path: args.path }, this.options.dataPath ?? "");
          const result = await readDocumentText(path);
          return result.kind === "text" ? { ...result, revision: createHash("sha256").update(await readFile(path)).digest("hex") } : result;
        }
        if (/\.(pdf|docx|xlsx|pptx)$/i.test(args.path)) return readDocumentText(await resolveWorkspacePath(coworker.workspacePath, args.path));
        return readWorkspaceText(coworker.workspacePath, args.path);
      }
      case "files.write": {
        const args = schemas["files.write"].parse(rawArgs);
        const saved = args.root && args.root !== "workspace"
          ? await writeGrantedText(coworker, { root: args.root, path: args.path }, this.options.dataPath ?? "", args.content, args.expectedRevision)
          : await writeWorkspaceText(coworker.workspacePath, args.path, args.content, args.expectedRevision, { approvedContextPath });
        const result = { path: args.root && args.root !== "workspace" ? saved.filePath : args.path, bytes: Buffer.byteLength(args.content), revision: saved.revision };
        if (saved.managed) return result;
        const artifact = this.database.createArtifact({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          name: args.path.split("/").at(-1) ?? args.path,
          mimeType: "text/plain",
          filePath: saved.filePath,
        });
        return { ...result, artifactId: artifact.id };
      }
      case "files.edit": {
        const args = schemas["files.edit"].parse(rawArgs);
        const saved = await editWorkspaceText(coworker.workspacePath, args, { approvedContextPath });
        // Return the applied item so approval-resumed models see user edits.
        const result = { path: args.path, bytes: Buffer.byteLength(saved.content), revision: saved.revision, appliedText: args.newText };
        if (saved.managed) return result;
        const artifact = this.database.createArtifact({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          name: args.path.split("/").at(-1) ?? args.path,
          mimeType: "text/plain",
          filePath: saved.filePath,
        });
        return { ...result, artifactId: artifact.id };
      }
      case "folders.list": {
        const args = schemas["folders.list"].parse(rawArgs);
        if (!args.folder) {
          return {
            readOnly: coworker.sharedFolders.every(f => f.access !== "read-write"),
            folders: coworker.sharedFolders.map((folder) => ({
              folder: folder.alias, root: folder.id, access: folder.access ?? "read", defaultOutput: !!folder.defaultOutput,
              path: folder.path,
            })),
          };
        }
        const path = await resolveSharedFolderPath(
          coworker.sharedFolders,
          args.folder,
          args.path,
          { dataPath: this.options.dataPath },
        );
        const entries = await readdir(path, { withFileTypes: true });
        return {
          folder: args.folder,
          path: args.path,
          readOnly: true,
          entries: entries.map((entry) => ({
            name: entry.name,
            type: entry.isDirectory() ? "directory" : "file",
          })),
        };
      }
      case "folders.read": {
        const args = schemas["folders.read"].parse(rawArgs);
        const path = await resolveSharedFolderPath(
          coworker.sharedFolders,
          args.folder,
          args.path,
          { dataPath: this.options.dataPath },
        );
        const document = await readDocumentText(path);
        return { folder: args.folder, path: args.path, readOnly: true, ...document };
      }
      case "invoice.create": {
        const args = schemas["invoice.create"].parse(rawArgs);
        const invoiceNumber = `INV-${createHash("sha256")
          .update(toolCall.id)
          .digest("hex")
          .slice(0, 8)
          .toUpperCase()}`;
        const issuedAt = new Date();
        const dueAt = new Date(issuedAt);
        dueAt.setUTCDate(dueAt.getUTCDate() + args.dueDays);
        const total = args.lineItems.reduce((sum, item) => sum + item.quantity * item.rate, 0);
        const lines = [
          `# Invoice ${invoiceNumber}`,
          "",
          `**Bill to:** ${args.client}`,
          args.recipientEmail ? `**Email:** ${args.recipientEmail}` : "",
          `**Issued:** ${issuedAt.toISOString().slice(0, 10)}`,
          `**Due:** ${dueAt.toISOString().slice(0, 10)}`,
          "",
          "| Description | Quantity | Rate | Amount |",
          "| --- | ---: | ---: | ---: |",
          ...args.lineItems.map(
            (item) =>
              `| ${item.description.replaceAll("|", "\\|")} | ${item.quantity} | ${formatMoney(item.rate, args.currency)} | ${formatMoney(item.quantity * item.rate, args.currency)} |`,
          ),
          "",
          `## Total: ${formatMoney(total, args.currency)}`,
          "",
        ].filter(Boolean);
        const markdown = lines.join("\n");
        const plainText = [
          `Invoice ${invoiceNumber}`,
          `Bill to: ${args.client}`,
          args.recipientEmail ? `Email: ${args.recipientEmail}` : "",
          `Issued: ${issuedAt.toISOString().slice(0, 10)}`,
          `Due: ${dueAt.toISOString().slice(0, 10)}`,
          "",
          ...args.lineItems.map(
            (item) =>
              `${item.description}: ${item.quantity} × ${formatMoney(item.rate, args.currency)} = ${formatMoney(item.quantity * item.rate, args.currency)}`,
          ),
          "",
          `Total: ${formatMoney(total, args.currency)}`,
          "",
        ]
          .filter((line, index, all) => line !== "" || all[index - 1] !== "")
          .join("\n");
        const extension = args.format === "markdown" ? "md" : args.format;
        const relativePath = `invoices/${invoiceNumber}.${extension}`;
        const root = outputRoot(coworker, args.root);
        const bytes = args.format === "pdf" || args.format === "docx"
          ? await createDocument(args.format, markdown, invoiceNumber)
          : Buffer.from(args.format === "txt" ? plainText : markdown);
        const path = await saveNewFile(this.database.getCoworker(coworker.id), { root, path: relativePath }, this.options.dataPath ?? "", bytes);
        const mimeType =
          args.format === "pdf"
            ? "application/pdf"
            : args.format === "docx"
              ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              : args.format === "markdown"
                ? "text/markdown"
                : "text/plain";
        const artifact = this.database.createArtifact({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          name: basename(path),
          mimeType,
          filePath: path,
        });
        return {
          invoiceNumber,
          client: args.client,
          total,
          currency: args.currency,
          dueAt: dueAt.toISOString(),
          format: args.format,
          path: root === "workspace" ? relative(await resolveWorkspacePath(coworker.workspacePath, "."), path).replaceAll("\\", "/") : path,
          artifactId: artifact.id,
        };
      }
      case "documents.export": {
        const args = schemas["documents.export"].parse(rawArgs);
        let sourcePath: string | null = null;
        let content: string;
        let parsedSource: ReturnType<typeof posix.parse>;
        if (args.sourcePath !== undefined) {
          sourcePath = args.sourcePath.replaceAll("\\", "/");
          const sourceExtension = posix.extname(sourcePath).toLowerCase();
          if (![".md", ".markdown", ".txt"].includes(sourceExtension)) {
            throw new Error("Document export supports Markdown and plain-text source files");
          }
          const absoluteSourcePath = await resolveWorkspacePath(
            coworker.workspacePath,
            sourcePath,
          );
          const sourceStats = await stat(absoluteSourcePath);
          if (!sourceStats.isFile()) throw new Error("Document export source must be a file");
          if (sourceStats.size > 5_000_000) {
            throw new Error("Document export source is larger than 5 MB");
          }
          content = await readFile(absoluteSourcePath, "utf8");
          parsedSource = posix.parse(sourcePath);
        } else {
          const normalizedName = args.name!.replaceAll("\\", "/");
          const baseName = posix
            .basename(normalizedName)
            .replace(/\.(?:pdf|docx?|xlsx?|csv|pptx?)$/i, "");
          if (!baseName || baseName === "." || baseName === "..") {
            throw new Error("Document name must contain a valid file name");
          }
          sourcePath = null;
          content = args.content!;
          parsedSource = {
            root: "",
            dir: posix.dirname(normalizedName) === "." ? "" : posix.dirname(normalizedName),
            base: baseName,
            ext: "",
            name: baseName,
          };
        }
        const files = [];
        const root = outputRoot(coworker, args.root);

        for (const format of args.formats) {
          const relativePath = posix.join(
            parsedSource.dir,
            `${parsedSource.name}.${format}`,
          );
          const destination = { root, path: relativePath };
          const bytes = await createDocument(
            format as DocumentFormat,
            content,
            parsedSource.name,
          );
          const absolutePath = await saveNewFile(this.database.getCoworker(coworker.id), destination, this.options.dataPath ?? "", bytes);
          const artifact = this.database.createArtifact({
            taskId: toolCall.taskId,
            coworkerId: coworker.id,
            name: basename(absolutePath),
            mimeType:
              format === "pdf"
                ? "application/pdf"
                : format === "docx"
                  ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  : format === "xlsx"
                    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    : format === "pptx"
                      ? "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                      : "text/csv",
            filePath: absolutePath,
          });
          files.push({
            format,
            path: root !== "workspace" ? absolutePath : relative(await resolveWorkspacePath(coworker.workspacePath, "."), absolutePath).replaceAll("\\", "/"),
            bytes: bytes.byteLength,
            artifactId: artifact.id,
          });
        }

        return { sourcePath, files };
      }
      case "email.create_draft": {
        const args = schemas["email.create_draft"].parse(rawArgs);
        const integration = this.database.getEmailIntegration();
        const fromAddress = String(integration?.config.fromAddress || "coworker@localhost");
        const draft = await createEmailDraft({
          payload: normalizeEmailPayload(args),
          workspacePath: coworker.workspacePath,
          fromAddress,
          draftId: toolCall.idempotencyKey,
        });
        const artifact = this.database.createArtifact({
          taskId: toolCall.taskId,
          coworkerId: coworker.id,
          name: draft.filePath.split("/").at(-1) ?? "draft.eml",
          mimeType: "message/rfc822",
          filePath: draft.filePath,
        });
        return {
          path: relative(coworker.workspacePath, draft.filePath),
          artifactId: artifact.id,
          recipients: normalizeEmailPayload(args).to,
        };
      }
      case "schedules.create": {
        const args = schemas["schedules.create"].parse(rawArgs);
        if (!this.actions.createSchedule) {
          throw new Error("The local scheduler is unavailable");
        }
        if (
          args.scheduleType === "once" &&
          args.runAt &&
          new Date(args.runAt).getTime() <= Date.now()
        ) {
          throw new Error("A one-time schedule must run in the future");
        }
        const schedule = this.actions.createSchedule({
          coworkerId: coworker.id,
          // Reply where the schedule was asked for, not in whichever thread
          // happens to be the coworker's default.
          conversationId: this.database.getTask(toolCall.taskId).threadId,
          name: args.name,
          scheduleType: args.scheduleType,
          cronExpression: args.cronExpression,
          runAt: args.runAt,
          timezone: args.timezone,
          taskTemplate: args.taskTemplate,
          enabled: args.enabled,
        });
        return {
          scheduleId: schedule.id,
          name: schedule.name,
          scheduleType: schedule.scheduleType,
          cronExpression: schedule.cronExpression,
          runAt: schedule.runAt,
          timezone: schedule.timezone,
          nextRunAt: schedule.nextRunAt,
          taskTemplate: schedule.taskTemplate,
          enabled: schedule.enabled,
        };
      }
      case "email.send": {
        const args = schemas["email.send"].parse(rawArgs);
        const integration =
          this.database.getEmailIntegration() ??
          this.database.upsertEmailIntegration({
            name: "Local outbox",
            mode: "local-outbox",
            credentialKey: null,
          });
        return sendEmail({
          integration,
          credentials: this.credentials,
          outboxPath: this.outboxPath,
          workspacePath: coworker.workspacePath,
          payload: normalizeEmailPayload(args),
          idempotencyKey: toolCall.idempotencyKey,
        });
      }
      case "telegram.send": {
        const args = schemas["telegram.send"].parse(rawArgs);
        const task = this.database.getTask(toolCall.taskId);
        return sendCoworkerTelegramMessage({
          database: this.database,
          credentials: this.credentials,
          workspacePath: coworker.workspacePath,
          conversationId: task.threadId,
          coworkerId: coworker.id,
          integrationId: args.integrationId,
          integrationName: args.integrationName,
          integrationDestination: args.integrationDestination,
          integrationBinding: args.integrationBinding,
          requestContext: requestContextForTask(task),
          message: args.message,
          attachments: args.attachments,
          fetchImpl: this.options.telegramFetch,
        });
      }
      case "discord.send": {
        const args = schemas["discord.send"].parse(rawArgs);
        const task = this.database.getTask(toolCall.taskId);
        return sendCoworkerDiscordMessage({
          database: this.database,
          credentials: this.credentials,
          workspacePath: coworker.workspacePath,
          conversationId: task.threadId,
          coworkerId: coworker.id,
          integrationId: args.integrationId,
          integrationName: args.integrationName,
          integrationDestination: args.integrationDestination,
          integrationBinding: args.integrationBinding,
          requestContext: requestContextForTask(task),
          message: args.message,
          attachments: args.attachments,
          fetchImpl: this.options.discordFetch,
        });
      }
      default: {
        if (isComputerTool(toolCall.toolName)) {
          if (!this.actions.computer) throw new Error("The shared computer is unavailable");
          const result = await executeComputerTool(this.actions.computer, toolCall.toolName, rawArgs, {
            taskId: toolCall.taskId,
            coworkerId: coworker.id,
            coworkerWorkspacePath: coworker.workspacePath,
          });
          if (toolCall.toolName === "computer.download_file") {
            const saved = result as { workspacePath: string; filePath: string; bytes: number };
            const artifact = this.database.createArtifact({
              taskId: toolCall.taskId,
              coworkerId: coworker.id,
              name: posix.basename(saved.workspacePath),
              mimeType: "application/octet-stream",
              filePath: saved.filePath,
            });
            return { workspacePath: saved.workspacePath, bytes: saved.bytes, artifactId: artifact.id };
          }
          return result;
        }
        throw new Error(`Unknown or uncontrolled tool: ${toolCall.toolName}`);
      }
    }
  }

  releaseBrowserTask(taskId: string): void {
    this.actions.browser?.releaseTask(taskId);
    this.actions.computer?.releaseTask(taskId);
  }
}
