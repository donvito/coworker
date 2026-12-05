import { folderId } from "@main/tools/shared-folders";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  sql,
} from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle, type NodeSQLiteDatabase } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import { appColorModes, appThemes, remoteModelProviders } from "@shared/contracts";
import { isCustomModelProvider } from "@shared/model-providers";
import type {
  ActivityItem,
  PeerTask,
  AppSettings,
  Approval,
  ApprovalDecisionInput,
  ApprovalStatus,
  Artifact,
  Conversation,
  Coworker,
  CreateConversationInput,
  CreateCoworkerInput,
  CreateScheduleInput,
  CreateTaskInput,
  DiscussionSession,
  EmailIntegrationMode,
  Integration,
  Message,
  ModelEndpoint,
  RuntimeStatus,
  Schedule,
  SharedFolder,
  Skill,
  Task,
  TaskImageAttachment,
  TaskStatus,
  ToolCall,
  UpdateConversationInput,
  UpdateCoworkerInput,
  UpdateScheduleInput,
} from "@shared/contracts";
import {
  activity,
  appMetadata,
  approvals,
  artifacts,
  conversationMembers,
  conversations,
  coworkerSkills,
  coworkers,
  discussionSessions,
  integrations,
  messageMentions,
  messages,
  modelEndpoints,
  schedules,
  settings,
  sideEffects,
  skillResources,
  skills,
  taskCheckpoints,
  taskImageAttachments,
  peerTasks,
  tasks,
  toolCalls,
} from "./schema";

type DrizzleDatabase = NodeSQLiteDatabase;
type AddMessageInput = Omit<
  Message,
  | "id"
  | "createdAt"
  | "mentionedCoworkerIds"
  | "conversationId"
  | "coworkerId"
  | "authorName"
> & {
  conversationId?: string;
  coworkerId?: string | null;
  authorName?: string;
  mentionedCoworkerIds?: string[];
};

const defaultSettings: AppSettings = {
  runInBackground: true,
  launchAtLogin: false,
  demoMode: true,
  theme: "graphite",
  colorMode: "light",
  showReasoning: true,
  globalOperatingInstructions:
    "When essential information is missing or ambiguous, ask a concise follow-up question before acting. Do not invent names, dates, recipients, amounts, document details, or other required information. Before creating a document, confirm its output format if the user has not already selected one.",
  defaultModelProvider: null,
  defaultModelName: null,
};

function now(): string {
  return new Date().toISOString();
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || value.length === 0) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function json(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function coworkerFromRow(row: typeof coworkers.$inferSelect): Coworker {
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    description: row.description,
    avatarIndex: row.avatarIndex,
    avatarImage: row.avatarImage,
    isPrimary: row.isPrimary,
    tags: parseJson<string[]>(row.tagsJson, []),
    systemPrompt: row.systemPrompt,
    modelProvider: row.modelProvider as Coworker["modelProvider"],
    modelName: row.modelName,
    status: row.status,
    runtimeStatus: row.runtimeStatus as RuntimeStatus,
    workspacePath: row.workspacePath,
    enabledTools: parseJson<string[]>(row.enabledToolsJson, []),
    enabledSkillIds: [],
    policies: parseJson<Coworker["policies"]>(row.policiesJson, {}),
    sharedFolders: parseJson<Coworker["sharedFolders"]>(row.sharedFoldersJson, []).map(folder => ({ ...folder, id: folder.id ?? folderId(folder.path), access: folder.access ?? "read" })),
    workMode: row.workMode === "computer" ? "computer" : "local",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function skillFromRow(row: typeof skills.$inferSelect): Skill {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    content: row.content,
    sourceUrl: row.sourceUrl,
    bundled: row.bundled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function taskFromRow(row: typeof tasks.$inferSelect): Task {
  return {
    id: row.id,
    coworkerId: row.coworkerId,
    scheduleId: row.scheduleId,
    runId: String(row.runId),
    threadId: String(row.threadId),
    sourceMessageId: row.sourceMessageId,
    discussionId: row.discussionId,
    discussionTurn: row.discussionTurn,
    title: row.title,
    input: row.input,
    status: row.status as TaskStatus,
    source: row.source,
    priority: row.priority,
    result: row.result,
    error: row.error,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    workMode: row.workMode === "computer" ? "computer" : "local",
  };
}

function discussionFromRow(
  row: typeof discussionSessions.$inferSelect,
): DiscussionSession {
  return {
    id: row.id,
    conversationId: row.conversationId,
    sourceMessageId: row.sourceMessageId,
    participantIds: parseJson<string[]>(row.participantIdsJson, []),
    nextTurn: row.nextTurn,
    turnLimit: row.turnLimit,
    hardLimit: row.hardLimit,
    status: row.status,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function conversationFromRow(row: typeof conversations.$inferSelect): Conversation {
  return {
    id: row.id,
    coworkerId: row.coworkerId,
    kind: row.kind,
    memberIds: [],
    title: row.title,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function taskImageAttachmentFromRow(
  row: typeof taskImageAttachments.$inferSelect,
): TaskImageAttachment {
  return {
    id: row.id,
    taskId: row.taskId,
    coworkerId: row.coworkerId,
    name: row.name,
    mimeType: row.mimeType,
    relativePath: row.relativePath,
    size: row.size,
    createdAt: row.createdAt,
  };
}

function messageFromRow(row: typeof messages.$inferSelect): Message {
  return {
    id: row.id,
    conversationId: row.conversationId,
    coworkerId: row.coworkerId,
    authorName: row.authorName,
    taskId: row.taskId,
    role: row.role,
    content: row.content,
    mentionedCoworkerIds: [],
    createdAt: row.createdAt,
  };
}

function toolCallFromRow(row: typeof toolCalls.$inferSelect): ToolCall {
  return {
    id: row.id,
    taskId: row.taskId,
    coworkerId: row.coworkerId,
    toolName: row.toolName,
    arguments: parseJson(row.argumentsJson, null),
    result: parseJson(row.resultJson, null),
    status: row.status,
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}

function approvalFromRow(row: typeof approvals.$inferSelect): Approval {
  return {
    id: row.id,
    taskId: row.taskId,
    coworkerId: row.coworkerId,
    toolCallId: row.toolCallId,
    actionType: row.actionType,
    summary: row.summary,
    proposedPayload: parseJson(row.proposedPayloadJson, null),
    decidedPayload: parseJson(row.decidedPayloadJson, null),
    riskLevel: row.riskLevel,
    status: row.status as ApprovalStatus,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
  };
}

function scheduleFromRow(row: typeof schedules.$inferSelect): Schedule {
  return {
    id: row.id,
    coworkerId: row.coworkerId,
    conversationId: row.conversationId,
    name: row.name,
    scheduleType: row.scheduleType,
    cronExpression: row.cronExpression,
    runAt: row.runAt,
    timezone: row.timezone,
    taskTemplate: parseJson<Schedule["taskTemplate"]>(row.taskTemplateJson, {
      title: "Scheduled task",
      input: "",
    }),
    enabled: row.enabled,
    lastRunAt: row.lastRunAt,
    nextRunAt: row.nextRunAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function artifactFromRow(row: typeof artifacts.$inferSelect): Artifact {
  return {
    id: row.id,
    taskId: row.taskId,
    coworkerId: row.coworkerId,
    name: row.name,
    mimeType: row.mimeType,
    filePath: row.filePath,
    createdAt: row.createdAt,
  };
}

function activityFromRow(row: typeof activity.$inferSelect): ActivityItem {
  return {
    id: row.id,
    coworkerId: row.coworkerId,
    taskId: row.taskId,
    type: row.type,
    summary: row.summary,
    metadata: parseJson(row.metadataJson, null),
    createdAt: row.createdAt,
  };
}

function integrationFromRow(row: typeof integrations.$inferSelect): Integration {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    mode: row.mode,
    status: row.status,
    credentialKey: row.credentialKey,
    config: parseJson(row.configJson, {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function resolveMigrationsFolder(): string {
  const resourcesPath = Reflect.get(process, "resourcesPath");
  if (typeof resourcesPath === "string") {
    const packaged = join(resourcesPath, "drizzle");
    if (existsSync(packaged)) return packaged;
  }
  const development = join(process.cwd(), "drizzle");
  if (existsSync(development)) return development;
  throw new Error(`Drizzle migrations were not found at ${development}`);
}

export class CoworkerDatabase {
  readonly path: string;
  private readonly sqlite: DatabaseSync;
  private readonly database: DrizzleDatabase;

  constructor(path: string) {
    this.path = path;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.sqlite = new DatabaseSync(path, {
      enableForeignKeyConstraints: true,
      enableDoubleQuotedStringLiterals: false,
    });
    this.sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.database = drizzle({ client: this.sqlite });
    const migrationsFolder = resolveMigrationsFolder();
    this.backupBeforePendingMigrations(migrationsFolder);
    migrate(this.database, { migrationsFolder });
    this.backfillLegacyConversations();
    this.ensureSettings();
  }

  close(): void {
    this.sqlite.close();
  }

  transaction<T>(operation: () => T): T {
    if (!this.sqlite.isTransaction) {
      return this.database.transaction(() => operation() as never, { behavior: "immediate" }) as T;
    }
    // Public database operations may compose other atomic operations, such as
    // creating a conversation while configuring a connection.
    const savepoint = `nested_${randomUUID().replaceAll("-", "")}`;
    this.sqlite.exec(`SAVEPOINT ${savepoint}`);
    try {
      const result = operation();
      this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      this.sqlite.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      this.sqlite.exec(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  }

  backup(destinationPath: string): string {
    if (this.path === ":memory:") throw new Error("In-memory databases cannot be backed up");
    mkdirSync(dirname(destinationPath), { recursive: true });
    const escaped = destinationPath.replaceAll("'", "''");
    this.sqlite.exec(`VACUUM INTO '${escaped}'`);
    return destinationPath;
  }

  private backupBeforePendingMigrations(migrationsFolder: string): string | null {
    if (this.path === ":memory:") return null;
    const userTableCount =
      this.database.get<{ count: number }>(sql`
        SELECT count(*) AS count
        FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
          AND name <> '__drizzle_migrations'
      `)?.count ?? 0;
    if (userTableCount === 0) return null;

    const hasMigrationJournal = this.database.get<{ name: string }>(sql`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table' AND name = '__drizzle_migrations'
    `);
    const appliedHashes = new Set(
      hasMigrationJournal
        ? this.database
            .all<{ hash: string }>(sql`SELECT hash FROM __drizzle_migrations`)
            .map((migration) => migration.hash)
        : [],
    );
    const pendingMigrations = readMigrationFiles({ migrationsFolder }).filter(
      (migration) => !appliedHashes.has(migration.hash),
    );
    const latestPending = pendingMigrations.at(-1);
    if (!latestPending) return null;

    const databaseName = basename(this.path, extname(this.path));
    const migrationName = latestPending.name.replaceAll(/[^a-zA-Z0-9._-]/g, "_");
    const destinationPath = join(
      dirname(this.path),
      "backups",
      `${databaseName}-before-${migrationName}-${latestPending.hash.slice(0, 12)}.db`,
    );
    if (existsSync(destinationPath)) return destinationPath;
    return this.backup(destinationPath);
  }

  private backfillLegacyConversations(): void {
    this.database.run(sql`
      INSERT OR IGNORE INTO conversations(id, coworker_id, kind, title, created_at, updated_at)
      SELECT
        ${tasks.threadId},
        ${tasks.coworkerId},
        'direct',
        MIN(${tasks.title}),
        MIN(${tasks.createdAt}),
        MAX(COALESCE(${tasks.completedAt}, ${tasks.startedAt}, ${tasks.createdAt}))
      FROM ${tasks}
      WHERE ${tasks.threadId} IS NOT NULL AND ${tasks.threadId} <> ''
      GROUP BY ${tasks.threadId}, ${tasks.coworkerId}
    `);
    this.database.run(sql`
      INSERT OR IGNORE INTO conversations(id, coworker_id, kind, title, created_at, updated_at)
      SELECT
        'coworker:' || ${coworkers.id},
        ${coworkers.id},
        'direct',
        'New conversation',
        ${coworkers.createdAt},
        ${coworkers.updatedAt}
      FROM ${coworkers}
      WHERE NOT EXISTS (
        SELECT 1 FROM ${conversations}
        WHERE ${conversations.coworkerId} = ${coworkers.id}
      )
    `);
    this.database.run(sql`
      INSERT OR IGNORE INTO conversation_members(conversation_id, coworker_id, created_at)
      SELECT id, coworker_id, created_at
      FROM conversations
      WHERE coworker_id IS NOT NULL
    `);
    this.database.run(sql`
      INSERT OR IGNORE INTO conversation_members(conversation_id, coworker_id, created_at)
      SELECT thread_id, coworker_id, MIN(created_at)
      FROM tasks
      WHERE thread_id IS NOT NULL AND thread_id <> ''
      GROUP BY thread_id, coworker_id
    `);
  }

  private ensureSettings(): void {
    const timestamp = now();
    for (const [key, value] of Object.entries(defaultSettings)) {
      this.database
        .insert(settings)
        .values({ key, valueJson: json(value), updatedAt: timestamp })
        .onConflictDoNothing()
        .run();
    }
  }

  getSettings(): AppSettings {
    const rows = this.database
      .select({ key: settings.key, valueJson: settings.valueJson })
      .from(settings)
      .all();
    const stored = new Map(
      rows.map((row) => [row.key, parseJson<unknown>(row.valueJson, undefined)]),
    );
    const provider = stored.get("defaultModelProvider");
    const modelName = stored.get("defaultModelName");
    const configuredProvider =
      typeof provider === "string" &&
      (remoteModelProviders.some((candidate) => candidate === provider) ||
        isCustomModelProvider(provider))
        ? (provider as AppSettings["defaultModelProvider"])
        : null;
    const configuredModelName =
      configuredProvider && typeof modelName === "string" && modelName.length > 0
        ? modelName
        : null;
    const storedTheme = stored.get("theme");
    const storedColorMode = stored.get("colorMode");
    const appSettings: AppSettings = {
      runInBackground: Boolean(
        stored.get("runInBackground") ?? defaultSettings.runInBackground,
      ),
      launchAtLogin: Boolean(stored.get("launchAtLogin") ?? defaultSettings.launchAtLogin),
      demoMode: Boolean(stored.get("demoMode") ?? defaultSettings.demoMode),
      theme: appThemes.find((candidate) => candidate === storedTheme) ?? defaultSettings.theme,
      colorMode:
        appColorModes.find((candidate) => candidate === storedColorMode) ?? defaultSettings.colorMode,
      showReasoning: Boolean(stored.get("showReasoning") ?? defaultSettings.showReasoning),
      globalOperatingInstructions:
        typeof stored.get("globalOperatingInstructions") === "string"
          ? String(stored.get("globalOperatingInstructions"))
          : defaultSettings.globalOperatingInstructions,
      defaultModelProvider: configuredProvider,
      defaultModelName: configuredModelName,
    };
    return appSettings;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.transaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        const valueJson = json(value);
        const updatedAt = now();
        this.database
          .insert(settings)
          .values({ key, valueJson, updatedAt })
          .onConflictDoUpdate({
            target: settings.key,
            set: { valueJson, updatedAt },
          })
          .run();
      }
    });
    return this.getSettings();
  }

  /** Raw access for feature settings that are not part of `AppSettings`. */
  getSettingValue(key: string): unknown {
    const row = this.database
      .select({ valueJson: settings.valueJson })
      .from(settings)
      .where(eq(settings.key, key))
      .get();
    return row ? parseJson<unknown>(row.valueJson, undefined) : undefined;
  }

  setSettingValue(key: string, value: unknown): void {
    const valueJson = json(value);
    const updatedAt = now();
    this.database
      .insert(settings)
      .values({ key, valueJson, updatedAt })
      .onConflictDoUpdate({ target: settings.key, set: { valueJson, updatedAt } })
      .run();
  }

  listModelEndpoints(): ModelEndpoint[] {
    return this.database
      .select()
      .from(modelEndpoints)
      .orderBy(asc(modelEndpoints.createdAt))
      .all()
      .map((row) => ({ ...row, id: row.id as ModelEndpoint["id"] }));
  }

  getModelEndpoint(id: string): ModelEndpoint | null {
    const row = this.database
      .select()
      .from(modelEndpoints)
      .where(eq(modelEndpoints.id, id))
      .get();
    return row ? { ...row, id: row.id as ModelEndpoint["id"] } : null;
  }

  upsertModelEndpoint(input: { id: string; name: string; baseUrl: string }): ModelEndpoint {
    const timestamp = now();
    this.database
      .insert(modelEndpoints)
      .values({
        id: input.id,
        name: input.name,
        baseUrl: input.baseUrl,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: modelEndpoints.id,
        set: { name: input.name, baseUrl: input.baseUrl, updatedAt: timestamp },
      })
      .run();
    return this.getModelEndpoint(input.id)!;
  }

  deleteModelEndpoint(id: string): void {
    this.database.delete(modelEndpoints).where(eq(modelEndpoints.id, id)).run();
  }

  getMetadata(key: string): string | null {
    return (
      this.database
        .select({ value: appMetadata.value })
        .from(appMetadata)
        .where(eq(appMetadata.key, key))
        .get()?.value ?? null
    );
  }

  setMetadata(key: string, value: string): void {
    const updatedAt = now();
    this.database
      .insert(appMetadata)
      .values({ key, value, updatedAt })
      .onConflictDoUpdate({
        target: appMetadata.key,
        set: { value, updatedAt },
      })
      .run();
  }

  listCoworkers(): Coworker[] {
    return this.database
      .select()
      .from(coworkers)
      .orderBy(asc(coworkers.createdAt))
      .all()
      .map((row) => this.withCoworkerSkills(coworkerFromRow(row)));
  }

  getCoworker(id: string): Coworker {
    const row = this.database.select().from(coworkers).where(eq(coworkers.id, id)).get();
    if (!row) throw new Error(`Coworker ${id} was not found`);
    return this.withCoworkerSkills(coworkerFromRow(row));
  }

  createCoworker(
    input: CreateCoworkerInput & { sharedFolders?: SharedFolder[] },
    workspacePath: string,
    id = randomUUID(),
  ): Coworker {
    const timestamp = now();
    this.database
      .insert(coworkers)
      .values({
        id,
        name: input.name,
        role: input.role,
        description: input.description ?? null,
        avatarIndex: input.avatarIndex ?? null,
        avatarImage: input.avatarImage ?? null,
        tagsJson: json(input.tags ?? []),
        systemPrompt: input.systemPrompt,
        modelProvider: input.modelProvider,
        modelName: input.modelName,
        status: "active",
        runtimeStatus: "STOPPED",
        workspacePath,
        enabledToolsJson: json(input.enabledTools),
        policiesJson: json(input.policies ?? {}),
        sharedFoldersJson: json(input.sharedFolders ?? []),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    this.createConversation({ coworkerId: id }, `coworker:${id}`);
    this.setCoworkerSkills(id, input.enabledSkillIds ?? []);
    this.addActivity({
      coworkerId: id,
      type: "coworker.created",
      summary: `${input.name} joined your team`,
      metadata: { role: input.role },
    });
    return this.getCoworker(id);
  }

  listConversations(coworkerId?: string): Conversation[] {
    const result = this.database
      .select()
      .from(conversations)
      .orderBy(desc(conversations.updatedAt), desc(conversations.createdAt))
      .all()
      .map((row) => this.withConversationMembers(conversationFromRow(row)));
    return coworkerId
      ? result.filter((conversation) => conversation.memberIds.includes(coworkerId))
      : result;
  }

  /** Returns the conversation with this id, creating it if needed. New tasks un-archive it. */
  findOrCreateDirectConversation(
    id: string,
    input: { coworkerId: string; title: string },
  ): Conversation {
    const existing = this.database
      .select()
      .from(conversations)
      .where(eq(conversations.id, id))
      .get();
    if (!existing) return this.createConversation({ coworkerId: input.coworkerId, title: input.title }, id);
    return this.getConversation(id);
  }

  createPeerTask(input: Omit<PeerTask, "createdAt" | "deliveredAt">): PeerTask {
    this.database
      .insert(peerTasks)
      .values({ ...input, createdAt: now() })
      .run();
    return this.getPeerTask(input.taskId)!;
  }

  getPeerTask(taskId: string): PeerTask | null {
    const row = this.database.select().from(peerTasks).where(eq(peerTasks.taskId, taskId)).get();
    return row ?? null;
  }

  /** Records extra mentions on a stored message (idempotent). */
  addMessageMentions(messageId: string, coworkerIds: string[]): void {
    const existing = new Set(this.getMessage(messageId).mentionedCoworkerIds);
    const fresh = [...new Set(coworkerIds)].filter((id) => !existing.has(id));
    if (fresh.length === 0) return;
    const timestamp = now();
    this.database
      .insert(messageMentions)
      .values(fresh.map((coworkerId) => ({ messageId, coworkerId, createdAt: timestamp })))
      .run();
  }

  listPeerTasks(): PeerTask[] {
    return this.database.select().from(peerTasks).all();
  }

  listUndeliveredPeerTasks(): PeerTask[] {
    return this.database.select().from(peerTasks).where(isNull(peerTasks.deliveredAt)).all();
  }

  /** Claims delivery exactly once; false means another caller already delivered it. */
  claimPeerTaskDelivery(taskId: string): boolean {
    return this.transaction(() => {
      const row = this.database
        .select()
        .from(peerTasks)
        .where(and(eq(peerTasks.taskId, taskId), isNull(peerTasks.deliveredAt)))
        .get();
      if (!row) return false;
      this.database
        .update(peerTasks)
        .set({ deliveredAt: now() })
        .where(eq(peerTasks.taskId, taskId))
        .run();
      return true;
    });
  }

  countRecentPeerRequests(firstId: string, secondId: string, sinceIso: string): number {
    return this.database
      .select({ taskId: peerTasks.taskId })
      .from(peerTasks)
      .where(
        and(
          eq(peerTasks.kind, "request"),
          gte(peerTasks.createdAt, sinceIso),
          sql`((${peerTasks.fromCoworkerId} = ${firstId} AND ${peerTasks.toCoworkerId} = ${secondId})
            OR (${peerTasks.fromCoworkerId} = ${secondId} AND ${peerTasks.toCoworkerId} = ${firstId}))`,
        ),
      )
      .all().length;
  }

  searchConversations(coworkerId: string, query: string, limit = 100): Conversation[] {
    const escapedQuery = query.trim().replaceAll(/([!%_])/g, "!$1").toLowerCase();
    if (!escapedQuery) return this.listConversations(coworkerId).slice(0, limit);
    const pattern = `%${escapedQuery}%`;
    const result = this.database
      .select()
      .from(conversations)
      .where(
        sql<boolean>`(
            lower(${conversations.title}) LIKE ${pattern} ESCAPE '!'
            OR EXISTS (
              SELECT 1 FROM tasks search_tasks
              WHERE search_tasks.thread_id = ${conversations.id}
                AND (
                  lower(search_tasks.title) LIKE ${pattern} ESCAPE '!'
                  OR lower(search_tasks.input) LIKE ${pattern} ESCAPE '!'
                  OR lower(coalesce(search_tasks.result, '')) LIKE ${pattern} ESCAPE '!'
                  OR lower(coalesce(search_tasks.error, '')) LIKE ${pattern} ESCAPE '!'
                )
            )
            OR EXISTS (
              SELECT 1
              FROM messages search_messages
              WHERE search_messages.conversation_id = ${conversations.id}
                AND lower(search_messages.content) LIKE ${pattern} ESCAPE '!'
            )
          )`,
      )
      .orderBy(desc(conversations.updatedAt), desc(conversations.createdAt))
      .limit(limit)
      .all()
      .map((row) => this.withConversationMembers(conversationFromRow(row)));
    return result.filter((conversation) => conversation.memberIds.includes(coworkerId));
  }

  getConversation(id: string): Conversation {
    const row = this.database.select().from(conversations).where(eq(conversations.id, id)).get();
    if (!row) throw new Error(`Conversation ${id} was not found`);
    return this.withConversationMembers(conversationFromRow(row));
  }

  createConversation(
    input: CreateConversationInput,
    id: string = randomUUID(),
  ): Conversation {
    const memberIds = [
      ...new Set([...(input.memberIds ?? []), ...(input.coworkerId ? [input.coworkerId] : [])]),
    ];
    const kind = input.kind ?? (memberIds.length > 1 ? "group" : "direct");
    if (kind === "direct" && memberIds.length !== 1) {
      throw new Error("A direct conversation must have exactly one coworker");
    }
    if (kind === "group" && memberIds.length < 2) {
      throw new Error("A group conversation must have at least two coworkers");
    }
    const members = memberIds.map((memberId) => this.getCoworker(memberId));
    const timestamp = now();
    this.transaction(() => {
      this.database
        .insert(conversations)
        .values({
          id,
          coworkerId: kind === "direct" ? memberIds[0]! : null,
          kind,
          title:
            input.title ??
            (kind === "direct"
              ? "New conversation"
              : members.map((member) => member.name).join(", ")),
          createdAt: timestamp,
          updatedAt: timestamp,
        })
        .run();
      this.database
        .insert(conversationMembers)
        .values(
          memberIds.map((memberId) => ({
            conversationId: id,
            coworkerId: memberId,
            createdAt: timestamp,
          })),
        )
        .run();
    });
    return this.getConversation(id);
  }

  setConversationArchived(id: string, archived: boolean): Conversation {
    const conversation = this.getConversation(id);
    this.database
      .update(conversations)
      .set({ archivedAt: archived ? now() : null })
      .where(eq(conversations.id, id))
      .run();
    this.addActivity({
      type: archived ? "conversation.archived" : "conversation.restored",
      summary: archived
        ? `Conversation “${conversation.title}” was archived`
        : `Conversation “${conversation.title}” was restored`,
    });
    return this.getConversation(id);
  }

  /** Deletes a conversation; members, messages, tasks, and discussions cascade. */
  deleteConversation(id: string): void {
    const conversation = this.getConversation(id);
    this.transaction(() => {
      // Delete the thread's tasks before the conversation row: the cascade
      // from discussion_sessions would otherwise SET NULL tasks.discussion_id
      // first, pushing multi-turn tasks into the partial unique index on
      // (source_message_id, coworker_id) and aborting the whole delete.
      this.database.delete(tasks).where(eq(tasks.threadId, id)).run();
      this.database.delete(conversations).where(eq(conversations.id, id)).run();
    });
    this.addActivity({
      type: "conversation.removed",
      summary: `Channel “${conversation.title}” was deleted`,
    });
  }

  updateConversation(id: string, input: UpdateConversationInput): Conversation {
    const conversation = this.getConversation(id);
    const memberIds = input.memberIds
      ? [...new Set(input.memberIds)]
      : conversation.memberIds;
    if (
      (conversation.kind === "direct" && memberIds.length !== 1) ||
      (conversation.kind === "group" && memberIds.length < 2)
    ) {
      throw new Error(
        conversation.kind === "direct"
          ? "A direct conversation must have exactly one coworker"
          : "A group conversation must have at least two coworkers",
      );
    }
    memberIds.forEach((memberId) => this.getCoworker(memberId));
    const updatedAt = now();
    this.transaction(() => {
      this.database
        .update(conversations)
        .set({
          title: input.title ?? conversation.title,
          coworkerId: conversation.kind === "direct" ? memberIds[0]! : null,
          updatedAt,
        })
        .where(eq(conversations.id, id))
        .run();
      if (input.memberIds) {
        this.database
          .delete(conversationMembers)
          .where(eq(conversationMembers.conversationId, id))
          .run();
        this.database
          .insert(conversationMembers)
          .values(
            memberIds.map((memberId) => ({
              conversationId: id,
              coworkerId: memberId,
              createdAt: updatedAt,
            })),
          )
          .run();
      }
    });
    return this.getConversation(id);
  }

  private withConversationMembers(conversation: Conversation): Conversation {
    const memberIds = this.database
      .select({ coworkerId: conversationMembers.coworkerId })
      .from(conversationMembers)
      .where(eq(conversationMembers.conversationId, conversation.id))
      .all()
      .map((row) => row.coworkerId);
    return { ...conversation, memberIds };
  }

  createDiscussion(input: {
    id?: string;
    conversationId: string;
    sourceMessageId: string;
    participantIds: string[];
    turnLimit?: number;
    hardLimit?: number;
  }): DiscussionSession {
    const conversation = this.getConversation(input.conversationId);
    const participantIds = [...new Set(input.participantIds)];
    if (participantIds.length < 2) {
      throw new Error("A discussion requires at least two coworkers");
    }
    if (participantIds.some((id) => !conversation.memberIds.includes(id))) {
      throw new Error("Discussion participants must belong to the conversation");
    }
    participantIds.forEach((id) => this.getCoworker(id));
    const id = input.id ?? randomUUID();
    const timestamp = now();
    const hardLimit = input.hardLimit ?? Math.max(8, participantIds.length);
    const turnLimit = input.turnLimit ?? hardLimit;
    if (turnLimit > hardLimit) throw new Error("Discussion turn limit exceeds its hard limit");
    this.database
      .insert(discussionSessions)
      .values({
        id,
        conversationId: input.conversationId,
        sourceMessageId: input.sourceMessageId,
        participantIdsJson: json(participantIds),
        nextTurn: 1,
        turnLimit,
        hardLimit,
        status: "active",
        error: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    return this.getDiscussion(id);
  }

  getDiscussion(id: string): DiscussionSession {
    const row = this.database
      .select()
      .from(discussionSessions)
      .where(eq(discussionSessions.id, id))
      .get();
    if (!row) throw new Error(`Discussion ${id} was not found`);
    return discussionFromRow(row);
  }

  findDiscussionBySourceMessage(sourceMessageId: string): DiscussionSession | null {
    const row = this.database
      .select()
      .from(discussionSessions)
      .where(eq(discussionSessions.sourceMessageId, sourceMessageId))
      .get();
    return row ? discussionFromRow(row) : null;
  }

  listDiscussions(conversationId?: string): DiscussionSession[] {
    const rows = conversationId
      ? this.database
          .select()
          .from(discussionSessions)
          .where(eq(discussionSessions.conversationId, conversationId))
          .orderBy(desc(discussionSessions.updatedAt))
          .all()
      : this.database
          .select()
          .from(discussionSessions)
          .orderBy(desc(discussionSessions.updatedAt))
          .all();
    return rows.map(discussionFromRow);
  }

  updateDiscussion(
    id: string,
    patch: Partial<
      Pick<
        DiscussionSession,
        "nextTurn" | "turnLimit" | "hardLimit" | "status" | "error"
      >
    >,
  ): DiscussionSession {
    this.getDiscussion(id);
    this.database
      .update(discussionSessions)
      .set({ ...patch, updatedAt: now() })
      .where(eq(discussionSessions.id, id))
      .run();
    return this.getDiscussion(id);
  }

  updateCoworker(
    id: string,
    input: UpdateCoworkerInput & { sharedFolders?: SharedFolder[] },
  ): Coworker {
    this.getCoworker(id);
    const patch: Partial<typeof coworkers.$inferInsert> = { updatedAt: now() };
    if (input.name !== undefined) patch.name = input.name;
    if (input.role !== undefined) patch.role = input.role;
    if (input.description !== undefined) patch.description = input.description;
    if (input.avatarIndex !== undefined) patch.avatarIndex = input.avatarIndex;
    if (input.avatarImage !== undefined) patch.avatarImage = input.avatarImage;
    if (input.tags !== undefined) patch.tagsJson = json(input.tags);
    if (input.isPrimary !== undefined) patch.isPrimary = input.isPrimary;
    if (input.systemPrompt !== undefined) patch.systemPrompt = input.systemPrompt;
    if (input.modelProvider !== undefined) patch.modelProvider = input.modelProvider;
    if (input.modelName !== undefined) patch.modelName = input.modelName;
    if (input.status !== undefined) patch.status = input.status;
    if (input.enabledTools !== undefined) patch.enabledToolsJson = json(input.enabledTools);
    if (input.policies !== undefined) patch.policiesJson = json(input.policies);
    if (input.sharedFolders !== undefined) patch.sharedFoldersJson = json(input.sharedFolders);
    if (input.workMode !== undefined) patch.workMode = input.workMode;
    // Single-primary invariant: promoting one coworker demotes the rest atomically.
    this.transaction(() => {
      if (input.isPrimary === true) {
        this.database
          .update(coworkers)
          .set({ isPrimary: false })
          .where(ne(coworkers.id, id))
          .run();
      }
      this.database.update(coworkers).set(patch).where(eq(coworkers.id, id)).run();
    });
    if (input.enabledSkillIds !== undefined) {
      this.setCoworkerSkills(id, input.enabledSkillIds);
    }
    const coworker = this.getCoworker(id);
    this.addActivity({
      coworkerId: id,
      type: "coworker.updated",
      summary: `${coworker.name}'s configuration was updated`,
      metadata: { fields: Object.keys(input) },
    });
    return coworker;
  }

  deleteCoworker(id: string): void {
    const coworker = this.getCoworker(id);
    this.database.delete(coworkers).where(eq(coworkers.id, id)).run();
    this.addActivity({
      type: "coworker.removed",
      summary: `${coworker.name} was removed`,
      metadata: { coworkerId: id },
    });
  }

  setRuntimeStatus(id: string, status: RuntimeStatus): Coworker {
    this.database
      .update(coworkers)
      .set({ runtimeStatus: status, updatedAt: now() })
      .where(eq(coworkers.id, id))
      .run();
    return this.getCoworker(id);
  }

  listSkills(): Skill[] {
    return this.database
      .select()
      .from(skills)
      .orderBy(desc(skills.bundled), asc(skills.name))
      .all()
      .map(skillFromRow);
  }

  getSkill(id: string): Skill {
    const row = this.database.select().from(skills).where(eq(skills.id, id)).get();
    if (!row) throw new Error(`Skill ${id} was not found`);
    return skillFromRow(row);
  }

  getSkillByName(name: string): Skill | null {
    const row = this.database.select().from(skills).where(eq(skills.name, name)).get();
    return row ? skillFromRow(row) : null;
  }

  upsertSkill(
    input: Pick<Skill, "name" | "description" | "content"> & {
      id?: string;
      sourceUrl?: string | null;
      bundled?: boolean;
    },
  ): Skill {
    const existing = this.getSkillByName(input.name);
    const id = existing?.id ?? input.id ?? randomUUID();
    const timestamp = now();
    const bundled = input.bundled ?? false;
    this.database
      .insert(skills)
      .values({
        id,
        name: input.name,
        description: input.description,
        content: input.content,
        sourceUrl: input.sourceUrl ?? null,
        bundled,
        createdAt: existing?.createdAt ?? timestamp,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        target: skills.name,
        set: {
          description: input.description,
          content: input.content,
          sourceUrl: input.sourceUrl ?? null,
          bundled: sql<boolean>`max(${skills.bundled}, ${bundled ? 1 : 0})`,
          updatedAt: timestamp,
        },
      })
      .run();
    const skill = this.getSkill(existing?.id ?? id);
    this.addActivity({
      type: existing ? "skill.updated" : "skill.installed",
      summary: `${skill.name} ${existing ? "was updated" : "was installed"}`,
      metadata: { skillId: skill.id, sourceUrl: skill.sourceUrl },
    });
    return skill;
  }

  removeSkill(id: string): void {
    const skill = this.getSkill(id);
    if (skill.bundled) throw new Error("Bundled skills cannot be removed");
    this.database.delete(skills).where(eq(skills.id, id)).run();
    this.addActivity({
      type: "skill.removed",
      summary: `${skill.name} was removed`,
      metadata: { skillId: id },
    });
  }

  replaceSkillResources(
    skillId: string,
    resources: Array<{ path: string; mimeType: string; content: Uint8Array }>,
  ): void {
    this.getSkill(skillId);
    this.transaction(() => {
      this.database.delete(skillResources).where(eq(skillResources.skillId, skillId)).run();
      for (const resource of resources) {
        this.database
          .insert(skillResources)
          .values({
            skillId,
            path: resource.path,
            mimeType: resource.mimeType,
            content: Buffer.from(resource.content),
          })
          .run();
      }
    });
  }

  listSkillResources(skillId: string): Array<{ path: string; mimeType: string; size: number }> {
    this.getSkill(skillId);
    return this.database
      .select({
        path: skillResources.path,
        mimeType: skillResources.mimeType,
        size: sql<number>`length(${skillResources.content})`,
      })
      .from(skillResources)
      .where(eq(skillResources.skillId, skillId))
      .orderBy(asc(skillResources.path))
      .all();
  }

  getSkillResource(
    skillId: string,
    path: string,
  ): { path: string; mimeType: string; content: Uint8Array } | null {
    const row = this.database
      .select({
        path: skillResources.path,
        mimeType: skillResources.mimeType,
        content: skillResources.content,
      })
      .from(skillResources)
      .where(and(eq(skillResources.skillId, skillId), eq(skillResources.path, path)))
      .get();
    if (!row) return null;
    return row;
  }

  listCoworkerSkillIds(coworkerId: string): string[] {
    return this.database
      .select({ skillId: coworkerSkills.skillId })
      .from(coworkerSkills)
      .where(eq(coworkerSkills.coworkerId, coworkerId))
      .orderBy(asc(coworkerSkills.createdAt), asc(coworkerSkills.skillId))
      .all()
      .map((row) => row.skillId);
  }

  listCoworkerSkills(coworkerId: string): Skill[] {
    return this.database
      .select()
      .from(skills)
      .innerJoin(coworkerSkills, eq(coworkerSkills.skillId, skills.id))
      .where(eq(coworkerSkills.coworkerId, coworkerId))
      .orderBy(desc(skills.bundled), asc(skills.name))
      .all()
      .map((row) => skillFromRow(row.skills));
  }

  setCoworkerSkills(coworkerId: string, skillIds: string[]): void {
    const uniqueIds = [...new Set(skillIds)];
    this.transaction(() => {
      this.database.delete(coworkerSkills).where(eq(coworkerSkills.coworkerId, coworkerId)).run();
      for (const skillId of uniqueIds) {
        this.getSkill(skillId);
        this.database
          .insert(coworkerSkills)
          .values({ coworkerId, skillId, createdAt: now() })
          .run();
      }
    });
  }

  private withCoworkerSkills(coworker: Coworker): Coworker {
    return { ...coworker, enabledSkillIds: this.listCoworkerSkillIds(coworker.id) };
  }

  createTask(input: CreateTaskInput, id = randomUUID()): Task {
    const coworker = this.getCoworker(input.coworkerId);
    const timestamp = now();
    const runId = input.runId ?? randomUUID();
    const threadId = input.threadId ?? `coworker:${input.coworkerId}`;
    const conversationRow = this.database
      .select()
      .from(conversations)
      .where(eq(conversations.id, threadId))
      .get();
    if (!conversationRow) {
      this.createConversation(
        { coworkerId: input.coworkerId, title: input.title },
        threadId,
      );
    } else {
      const conversation = this.getConversation(threadId);
      if (!conversation.memberIds.includes(input.coworkerId)) {
        throw new Error("Coworker is not a member of this conversation");
      }
      const existingTitle = conversationRow.title;
      this.database
        .update(conversations)
        .set({
          title: existingTitle === "New conversation" ? input.title : existingTitle,
          // New work means the thread is live again. Without this a scheduled
          // run would write into a conversation the roster filters out.
          archivedAt: null,
          updatedAt: timestamp,
        })
        .where(eq(conversations.id, threadId))
        .run();
    }
    this.database
      .insert(tasks)
      .values({
        id,
        coworkerId: input.coworkerId,
        scheduleId: input.scheduleId ?? null,
        runId,
        threadId,
        sourceMessageId: input.sourceMessageId ?? null,
        discussionId: input.discussionId ?? null,
        discussionTurn: input.discussionTurn ?? null,
        title: input.title,
        input: input.input,
        status: "QUEUED",
        source: input.source ?? "manual",
        priority: input.priority ?? 0,
        createdAt: timestamp,
        workMode: coworker.workMode ?? "local",
      })
      .run();
    if (input.persistUserMessage !== false) {
      this.addMessage({
        conversationId: threadId,
        coworkerId: null,
        authorName: "You",
        taskId: id,
        role: "user",
        content: input.input,
      });
    }
    this.addActivity({
      coworkerId: input.coworkerId,
      taskId: id,
      type: "task.queued",
      summary: input.title,
      metadata: { source: input.source ?? "manual" },
    });
    return this.getTask(id);
  }

  getTask(id: string): Task {
    const row = this.database.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!row) throw new Error(`Task ${id} was not found`);
    return taskFromRow(row);
  }

  getTaskByRunId(runId: string): Task | null {
    const row = this.database.select().from(tasks).where(eq(tasks.runId, runId)).get();
    return row ? taskFromRow(row) : null;
  }

  listTasksBySourceMessage(sourceMessageId: string): Task[] {
    return this.database
      .select()
      .from(tasks)
      .where(eq(tasks.sourceMessageId, sourceMessageId))
      .orderBy(asc(tasks.createdAt))
      .all()
      .map(taskFromRow);
  }

  addTaskImageAttachment(
    input: Omit<TaskImageAttachment, "createdAt">,
  ): TaskImageAttachment {
    const task = this.getTask(input.taskId);
    if (task.coworkerId !== input.coworkerId) {
      throw new Error("Image attachment coworker does not match its task");
    }
    const timestamp = now();
    this.database
      .insert(taskImageAttachments)
      .values({ ...input, createdAt: timestamp })
      .run();
    const row = this.database
      .select()
      .from(taskImageAttachments)
      .where(eq(taskImageAttachments.id, input.id))
      .get();
    if (!row) throw new Error(`Image attachment ${input.id} was not found`);
    return taskImageAttachmentFromRow(row);
  }

  listTaskImageAttachments(taskId: string): TaskImageAttachment[] {
    const rows = this.database
      .select()
      .from(taskImageAttachments)
      .where(eq(taskImageAttachments.taskId, taskId))
      .orderBy(asc(taskImageAttachments.createdAt), asc(taskImageAttachments.id))
      .all();
    return rows.map(taskImageAttachmentFromRow);
  }

  getTaskImageAttachment(id: string): TaskImageAttachment {
    const row = this.database
      .select()
      .from(taskImageAttachments)
      .where(eq(taskImageAttachments.id, id))
      .get();
    if (!row) throw new Error(`Image attachment ${id} was not found`);
    return taskImageAttachmentFromRow(row);
  }

  listImageAttachments(coworkerId?: string): TaskImageAttachment[] {
    const rows = coworkerId
      ? this.database
          .select()
          .from(taskImageAttachments)
          .where(eq(taskImageAttachments.coworkerId, coworkerId))
          .orderBy(asc(taskImageAttachments.createdAt), asc(taskImageAttachments.id))
          .all()
      : this.database
          .select()
          .from(taskImageAttachments)
          .orderBy(asc(taskImageAttachments.createdAt), asc(taskImageAttachments.id))
          .all();
    return rows.map(taskImageAttachmentFromRow);
  }

  listTasks(coworkerId?: string, limit = 500): Task[] {
    const rows = coworkerId
      ? this.database
          .select()
          .from(tasks)
          .where(eq(tasks.coworkerId, coworkerId))
          .orderBy(desc(tasks.createdAt))
          .limit(limit)
          .all()
      : this.database.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(limit).all();
    return rows.map(taskFromRow);
  }

  claimNextTask(coworkerId: string): Task | null {
    return this.transaction(() => {
      const active = this.database
        .select({ id: tasks.id })
        .from(tasks)
        .where(
          and(
            eq(tasks.coworkerId, coworkerId),
            inArray(tasks.status, ["RUNNING", "WAITING_FOR_APPROVAL"]),
          ),
        )
        .limit(1)
        .get();
      if (active) return null;
      const row = this.database
        .select()
        .from(tasks)
        .where(and(eq(tasks.coworkerId, coworkerId), eq(tasks.status, "QUEUED")))
        .orderBy(desc(tasks.priority), asc(tasks.createdAt))
        .limit(1)
        .get();
      if (!row) return null;
      const timestamp = now();
      this.database
        .update(tasks)
        .set({
          status: "RUNNING",
          startedAt: sql<string>`coalesce(${tasks.startedAt}, ${timestamp})`,
        })
        .where(eq(tasks.id, row.id))
        .run();
      return this.getTask(row.id);
    });
  }

  setTaskStatus(
    id: string,
    status: TaskStatus,
    options: { result?: string | null; error?: string | null } = {},
  ): Task {
    const completed = ["COMPLETED", "FAILED", "CANCELLED"].includes(status) ? now() : null;
    const patch: Partial<typeof tasks.$inferInsert> = { status };
    if (options.result != null) patch.result = options.result;
    if (options.error != null) patch.error = options.error;
    if (completed) patch.completedAt = completed;
    this.database.update(tasks).set(patch).where(eq(tasks.id, id)).run();
    const task = this.getTask(id);
    this.addActivity({
      coworkerId: task.coworkerId,
      taskId: task.id,
      type: `task.${status.toLowerCase()}`,
      summary: task.title,
      metadata: options.error ? { error: options.error } : undefined,
    });
    return task;
  }

  cancelTask(id: string): Task {
    const task = this.getTask(id);
    if (["COMPLETED", "FAILED", "CANCELLED"].includes(task.status)) return task;
    return this.transaction(() => {
      const pendingApprovalToolCalls = this.database
        .select({ toolCallId: approvals.toolCallId })
        .from(approvals)
        .where(and(eq(approvals.taskId, id), eq(approvals.status, "PENDING")));
      this.database
        .update(toolCalls)
        .set({ status: "DENIED", completedAt: now() })
        .where(and(eq(toolCalls.taskId, id), inArray(toolCalls.id, pendingApprovalToolCalls)))
        .run();
      this.database
        .update(approvals)
        .set({ status: "EXPIRED", decidedAt: now() })
        .where(and(eq(approvals.taskId, id), eq(approvals.status, "PENDING")))
        .run();
      return this.setTaskStatus(id, "CANCELLED");
    });
  }

  recoverInterruptedTasks(): number {
    return this.transaction(() => {
      const result = this.database
        .update(tasks)
        .set({ status: "QUEUED", source: "recovery" })
        .where(eq(tasks.status, "RUNNING"))
        .run();
      this.database
        .update(coworkers)
        .set({ runtimeStatus: "STOPPED", updatedAt: now() })
        .run();
      return Number(result.changes);
    });
  }

  addMessage(input: AddMessageInput, id: string = randomUUID()): Message {
    const timestamp = now();
    const task = input.taskId ? this.getTask(input.taskId) : null;
    const coworkerId =
      input.coworkerId === undefined
        ? input.role === "user"
          ? null
          : task?.coworkerId ?? null
        : input.coworkerId;
    const conversationId =
      input.conversationId ??
      task?.threadId ??
      (coworkerId ? `coworker:${coworkerId}` : null);
    if (!conversationId) throw new Error("A conversation is required for this message");
    this.getConversation(conversationId);
    const authorName =
      input.authorName ??
      (input.role === "user"
        ? "You"
        : coworkerId
          ? this.getCoworker(coworkerId).name
          : "Workroom");
    const mentionedCoworkerIds = [...new Set(input.mentionedCoworkerIds ?? [])];
    this.database
      .insert(messages)
      .values({
        id,
        conversationId,
        coworkerId,
        authorName,
        taskId: input.taskId,
        role: input.role,
        content: input.content,
        createdAt: timestamp,
      })
      .run();
    if (mentionedCoworkerIds.length > 0) {
      this.database
        .insert(messageMentions)
        .values(
          mentionedCoworkerIds.map((coworkerId) => ({
            messageId: id,
            coworkerId,
            createdAt: timestamp,
          })),
        )
        .run();
    }
    const row = this.database.select().from(messages).where(eq(messages.id, id)).get();
    if (!row) throw new Error(`Message ${id} was not found`);
    return this.withMessageMentions(messageFromRow(row));
  }

  listMessages(coworkerId: string, taskId?: string, limit = 500): Message[] {
    this.getCoworker(coworkerId);
    if (taskId) {
      const task = this.getTask(taskId);
      if (task.coworkerId !== coworkerId) throw new Error("Task does not belong to this coworker");
      return this.database
        .select()
        .from(messages)
        .where(eq(messages.taskId, taskId))
        .orderBy(asc(messages.createdAt))
        .limit(limit)
        .all()
        .map((row) => this.withMessageMentions(messageFromRow(row)));
    }
    const conversationIds = this.listConversations(coworkerId).map((conversation) => conversation.id);
    if (conversationIds.length === 0) return [];
    return this.database
      .select()
      .from(messages)
      .where(inArray(messages.conversationId, conversationIds))
      .orderBy(asc(messages.createdAt))
      .limit(limit)
      .all()
      .map((row) => this.withMessageMentions(messageFromRow(row)));
  }

  /** The newest `limit` messages, oldest first. */
  listAllMessages(limit = 2_000): Message[] {
    return this.database
      .select()
      .from(messages)
      .orderBy(desc(messages.createdAt))
      .limit(limit)
      .all()
      .reverse()
      .map((row) => this.withMessageMentions(messageFromRow(row)));
  }

  listConversationMessages(conversationId: string, limit?: number): Message[];
  listConversationMessages(
    coworkerId: string,
    conversationId: string,
    limit?: number,
  ): Message[];
  listConversationMessages(
    firstId: string,
    second?: string | number,
    third = 500,
  ): Message[] {
    const coworkerId = typeof second === "string" ? firstId : null;
    const conversationId = typeof second === "string" ? second : firstId;
    const limit = typeof second === "number" ? second : third;
    const conversation = this.getConversation(conversationId);
    if (coworkerId && !conversation.memberIds.includes(coworkerId)) {
      throw new Error("Coworker is not a member of this conversation");
    }
    return this.database
      .select()
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.createdAt))
      .limit(limit)
      .all()
      .map((row) => this.withMessageMentions(messageFromRow(row)));
  }

  getMessage(id: string): Message {
    const row = this.database.select().from(messages).where(eq(messages.id, id)).get();
    if (!row) throw new Error(`Message ${id} was not found`);
    return this.withMessageMentions(messageFromRow(row));
  }

  findMessage(id: string): Message | null {
    const row = this.database.select().from(messages).where(eq(messages.id, id)).get();
    return row ? this.withMessageMentions(messageFromRow(row)) : null;
  }

  private withMessageMentions(message: Message): Message {
    const mentionedCoworkerIds = this.database
      .select({ coworkerId: messageMentions.coworkerId })
      .from(messageMentions)
      .where(eq(messageMentions.messageId, message.id))
      .all()
      .map((row) => row.coworkerId);
    return { ...message, mentionedCoworkerIds };
  }

  saveCheckpoint(taskId: string, messages: unknown[], pendingTool?: unknown): void {
    const messagesJson = json(messages);
    const pendingToolJson = pendingTool === undefined ? null : json(pendingTool);
    const updatedAt = now();
    this.database
      .insert(taskCheckpoints)
      .values({ taskId, messagesJson, pendingToolJson, updatedAt })
      .onConflictDoUpdate({
        target: taskCheckpoints.taskId,
        set: { messagesJson, pendingToolJson, updatedAt },
      })
      .run();
  }

  getCheckpoint(taskId: string): { messages: unknown[]; pendingTool: unknown } | null {
    const row = this.database
      .select()
      .from(taskCheckpoints)
      .where(eq(taskCheckpoints.taskId, taskId))
      .get();
    if (!row) return null;
    return {
      messages: parseJson<unknown[]>(row.messagesJson, []),
      pendingTool: parseJson(row.pendingToolJson, null),
    };
  }

  createToolCall(input: {
    id?: string;
    taskId: string;
    coworkerId: string;
    toolName: string;
    arguments: unknown;
    idempotencyKey: string;
  }): ToolCall {
    const id = input.id ?? randomUUID();
    this.database
      .insert(toolCalls)
      .values({
        id,
        taskId: input.taskId,
        coworkerId: input.coworkerId,
        toolName: input.toolName,
        argumentsJson: json(input.arguments),
        status: "REQUESTED",
        idempotencyKey: input.idempotencyKey,
        createdAt: now(),
      })
      .onConflictDoNothing()
      .run();
    return this.getToolCallByIdempotencyKey(input.idempotencyKey);
  }

  getToolCall(id: string): ToolCall {
    const row = this.database.select().from(toolCalls).where(eq(toolCalls.id, id)).get();
    if (!row) throw new Error(`Tool call ${id} was not found`);
    return toolCallFromRow(row);
  }

  getToolCallByIdempotencyKey(key: string): ToolCall {
    const row = this.database
      .select()
      .from(toolCalls)
      .where(eq(toolCalls.idempotencyKey, key))
      .get();
    if (!row) throw new Error(`Tool call with idempotency key ${key} was not found`);
    return toolCallFromRow(row);
  }

  listToolCalls(taskId?: string): ToolCall[] {
    const rows = taskId
      ? this.database
          .select()
          .from(toolCalls)
          .where(eq(toolCalls.taskId, taskId))
          .orderBy(asc(toolCalls.createdAt))
          .all()
      : this.database.select().from(toolCalls).orderBy(asc(toolCalls.createdAt)).all();
    return rows.map(toolCallFromRow);
  }

  listConversationToolCalls(conversationId: string): ToolCall[] {
    return this.database
      .select({ toolCall: toolCalls })
      .from(toolCalls)
      .innerJoin(tasks, eq(tasks.id, toolCalls.taskId))
      .where(eq(tasks.threadId, conversationId))
      .orderBy(asc(toolCalls.createdAt))
      .all()
      .map((row) => toolCallFromRow(row.toolCall));
  }

  listCompletedToolCalls(toolName: string): ToolCall[] {
    return this.database
      .select()
      .from(toolCalls)
      .where(and(eq(toolCalls.toolName, toolName), eq(toolCalls.status, "COMPLETED")))
      .orderBy(asc(toolCalls.createdAt))
      .all()
      .map(toolCallFromRow);
  }

  updateToolCall(
    id: string,
    status: ToolCall["status"],
    result?: unknown,
  ): ToolCall {
    const completed = ["COMPLETED", "FAILED", "DENIED"].includes(status) ? now() : null;
    const patch: Partial<typeof toolCalls.$inferInsert> = { status };
    if (result !== undefined) patch.resultJson = json(result);
    if (completed) patch.completedAt = completed;
    this.database.update(toolCalls).set(patch).where(eq(toolCalls.id, id)).run();
    return this.getToolCall(id);
  }

  createApproval(input: {
    taskId: string;
    coworkerId: string;
    toolCallId: string;
    actionType: string;
    summary: string;
    proposedPayload: unknown;
    riskLevel: Approval["riskLevel"];
  }): Approval {
    return this.transaction(() => {
      const existing = this.database
        .select()
        .from(approvals)
        .where(eq(approvals.toolCallId, input.toolCallId))
        .get();
      if (existing) return approvalFromRow(existing);
      const id = randomUUID();
      const timestamp = now();
      this.database
        .insert(approvals)
        .values({
          id,
          taskId: input.taskId,
          coworkerId: input.coworkerId,
          toolCallId: input.toolCallId,
          actionType: input.actionType,
          summary: input.summary,
          proposedPayloadJson: json(input.proposedPayload),
          riskLevel: input.riskLevel,
          status: "PENDING",
          createdAt: timestamp,
        })
        .run();
      this.database
        .update(toolCalls)
        .set({ status: "WAITING_FOR_APPROVAL" })
        .where(eq(toolCalls.id, input.toolCallId))
        .run();
      this.database
        .update(tasks)
        .set({ status: "WAITING_FOR_APPROVAL" })
        .where(eq(tasks.id, input.taskId))
        .run();
      this.addActivity({
        coworkerId: input.coworkerId,
        taskId: input.taskId,
        type: "approval.requested",
        summary: input.summary,
        metadata: { approvalId: id, toolCallId: input.toolCallId },
      });
      return this.getApproval(id);
    });
  }

  getApproval(id: string): Approval {
    const row = this.database.select().from(approvals).where(eq(approvals.id, id)).get();
    if (!row) throw new Error(`Approval ${id} was not found`);
    return approvalFromRow(row);
  }

  getApprovalForTask(taskId: string): Approval | null {
    const row = this.database
      .select()
      .from(approvals)
      .where(
        and(
          eq(approvals.taskId, taskId),
          inArray(approvals.status, ["PENDING", "APPROVED", "EDITED", "REJECTED"]),
        ),
      )
      .orderBy(desc(approvals.createdAt))
      .limit(1)
      .get();
    return row ? approvalFromRow(row) : null;
  }

  listApprovals(status?: ApprovalStatus): Approval[] {
    const rows = status
      ? this.database
          .select()
          .from(approvals)
          .where(eq(approvals.status, status))
          .orderBy(asc(approvals.createdAt))
          .all()
      : this.database.select().from(approvals).orderBy(desc(approvals.createdAt)).all();
    return rows.map(approvalFromRow);
  }

  decideApproval(input: ApprovalDecisionInput): Approval {
    return this.transaction(() => {
      const approval = this.getApproval(input.approvalId);
      if (approval.status !== "PENDING") {
        throw new Error("This approval has already been decided");
      }
      const status: ApprovalStatus =
        input.decision === "approve" ? "APPROVED" : input.decision === "edit" ? "EDITED" : "REJECTED";
      const decidedPayload =
        input.decision === "edit" ? input.payload : input.payload ?? approval.proposedPayload;
      this.database
        .update(approvals)
        .set({ status, decidedPayloadJson: json(decidedPayload), decidedAt: now() })
        .where(eq(approvals.id, approval.id))
        .run();
      this.database
        .update(tasks)
        .set({ status: "QUEUED" })
        .where(eq(tasks.id, approval.taskId))
        .run();
      this.database
        .update(toolCalls)
        .set({ status: status === "REJECTED" ? "DENIED" : "REQUESTED" })
        .where(eq(toolCalls.id, approval.toolCallId))
        .run();
      this.addActivity({
        coworkerId: approval.coworkerId,
        taskId: approval.taskId,
        type: `approval.${status.toLowerCase()}`,
        summary: approval.summary,
        metadata: { approvalId: approval.id },
      });
      return this.getApproval(approval.id);
    });
  }

  createSchedule(input: CreateScheduleInput, nextRunAt: string | null): Schedule {
    const id = randomUUID();
    const timestamp = now();
    this.getCoworker(input.coworkerId);
    this.database
      .insert(schedules)
      .values({
        id,
        coworkerId: input.coworkerId,
        conversationId: input.conversationId ?? null,
        name: input.name,
        scheduleType: input.scheduleType,
        cronExpression: input.cronExpression ?? null,
        runAt: input.runAt ?? null,
        timezone: input.timezone,
        taskTemplateJson: json(input.taskTemplate),
        enabled: input.enabled !== false,
        nextRunAt,
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    this.addActivity({
      coworkerId: input.coworkerId,
      type: "schedule.created",
      summary: input.name,
      metadata: { scheduleId: id },
    });
    return this.getSchedule(id);
  }

  getSchedule(id: string): Schedule {
    const row = this.database.select().from(schedules).where(eq(schedules.id, id)).get();
    if (!row) throw new Error(`Schedule ${id} was not found`);
    return scheduleFromRow(row);
  }

  listSchedules(): Schedule[] {
    return this.database
      .select()
      .from(schedules)
      .orderBy(asc(schedules.createdAt))
      .all()
      .map(scheduleFromRow);
  }

  updateSchedule(
    id: string,
    input: UpdateScheduleInput,
    nextRunAt: string | null,
  ): Schedule {
    this.getSchedule(id);
    const patch: Partial<typeof schedules.$inferInsert> = {
      nextRunAt,
      updatedAt: now(),
    };
    if (input.conversationId !== undefined) patch.conversationId = input.conversationId;
    if (input.name !== undefined) patch.name = input.name;
    if (input.scheduleType !== undefined) patch.scheduleType = input.scheduleType;
    if (input.cronExpression !== undefined) patch.cronExpression = input.cronExpression;
    if (input.runAt !== undefined) patch.runAt = input.runAt;
    if (input.timezone !== undefined) patch.timezone = input.timezone;
    if (input.taskTemplate !== undefined) patch.taskTemplateJson = json(input.taskTemplate);
    if (input.enabled !== undefined) patch.enabled = input.enabled;
    this.database.update(schedules).set(patch).where(eq(schedules.id, id)).run();
    return this.getSchedule(id);
  }

  deleteSchedule(id: string): void {
    const schedule = this.getSchedule(id);
    this.database.delete(schedules).where(eq(schedules.id, id)).run();
    this.addActivity({
      coworkerId: schedule.coworkerId,
      type: "schedule.removed",
      summary: schedule.name,
      metadata: { scheduleId: id },
    });
  }

  listDueSchedules(at = now()): Schedule[] {
    return this.database
      .select()
      .from(schedules)
      .where(
        and(
          eq(schedules.enabled, true),
          isNotNull(schedules.nextRunAt),
          lte(schedules.nextRunAt, at),
        ),
      )
      .orderBy(asc(schedules.nextRunAt))
      .all()
      .map(scheduleFromRow);
  }

  getEarliestNextRun(): string | null {
    const row = this.database
      .select({ nextRunAt: schedules.nextRunAt })
      .from(schedules)
      .where(and(eq(schedules.enabled, true), isNotNull(schedules.nextRunAt)))
      .orderBy(asc(schedules.nextRunAt))
      .limit(1)
      .get();
    return row?.nextRunAt ?? null;
  }

  markScheduleRun(id: string, ranAt: string, nextRunAt: string | null): Schedule {
    const enabled = nextRunAt !== null;
    this.database
      .update(schedules)
      .set({ lastRunAt: ranAt, nextRunAt, enabled, updatedAt: now() })
      .where(eq(schedules.id, id))
      .run();
    return this.getSchedule(id);
  }

  createArtifact(input: Omit<Artifact, "id" | "createdAt">): Artifact {
    if (input.taskId) {
      const existing = this.database
        .select()
        .from(artifacts)
        .where(and(eq(artifacts.taskId, input.taskId), eq(artifacts.filePath, input.filePath)))
        .limit(1)
        .get();
      if (existing) return artifactFromRow(existing);
    }
    const id = randomUUID();
    this.database
      .insert(artifacts)
      .values({ id, ...input, createdAt: now() })
      .run();
    return this.getArtifact(id);
  }

  getArtifact(id: string): Artifact {
    const row = this.database.select().from(artifacts).where(eq(artifacts.id, id)).get();
    if (!row) throw new Error(`Artifact ${id} was not found`);
    return artifactFromRow(row);
  }

  deleteArtifact(id: string): Artifact {
    const artifact = this.getArtifact(id);
    this.database
      .delete(artifacts)
      .where(
        and(
          eq(artifacts.coworkerId, artifact.coworkerId),
          eq(artifacts.filePath, artifact.filePath),
        ),
      )
      .run();
    this.addActivity({
      coworkerId: artifact.coworkerId,
      taskId: artifact.taskId,
      type: "artifact.deleted",
      summary: `Deleted ${artifact.name}`,
      metadata: { artifactId: artifact.id },
    });
    return artifact;
  }

  listArtifacts(coworkerId?: string): Artifact[] {
    const rows = coworkerId
      ? this.database
          .select()
          .from(artifacts)
          .where(eq(artifacts.coworkerId, coworkerId))
          .orderBy(desc(artifacts.createdAt))
          .all()
      : this.database.select().from(artifacts).orderBy(desc(artifacts.createdAt)).all();
    return rows.map(artifactFromRow);
  }

  addActivity(
    input: {
      coworkerId?: string | null;
      taskId?: string | null;
      type: string;
      summary: string;
      metadata?: unknown;
    },
    id = randomUUID(),
  ): ActivityItem {
    this.database
      .insert(activity)
      .values({
        id,
        coworkerId: input.coworkerId ?? null,
        taskId: input.taskId ?? null,
        type: input.type,
        summary: input.summary,
        metadataJson: input.metadata === undefined ? null : json(input.metadata),
        createdAt: now(),
      })
      .run();
    const row = this.database.select().from(activity).where(eq(activity.id, id)).get();
    if (!row) throw new Error(`Activity ${id} was not found`);
    return activityFromRow(row);
  }

  listActivity(limit = 200): ActivityItem[] {
    return this.database
      .select()
      .from(activity)
      .orderBy(desc(activity.createdAt))
      .limit(limit)
      .all()
      .map(activityFromRow);
  }

  listIntegrations(): Integration[] {
    return this.database
      .select()
      .from(integrations)
      .orderBy(asc(integrations.createdAt))
      .all()
      .map(integrationFromRow);
  }

  listTelegramIntegrations(): Integration[] {
    return this.listIntegrations().filter((integration) => integration.type === "telegram");
  }

  listDiscordIntegrations(): Integration[] {
    return this.listIntegrations().filter((integration) => integration.type === "discord");
  }

  /**
   * Establishes a private root conversation for every bot connection. This is
   * deliberately idempotent and leaves the legacy conversation/messages in
   * place so upgrades retain history while new traffic is isolated.
   */
  migrateIntegrationRouting(): void {
    const coworkerIds = new Set(this.listCoworkers().map(coworker => coworker.id));
    this.transaction(() => {
      for (const integration of [...this.listTelegramIntegrations(), ...this.listDiscordIntegrations()]) {
        const config = integration.config;
        if (typeof config.coworkerId !== "string" || !coworkerIds.has(config.coworkerId)) continue;
        const current = typeof config.conversationId === "string"
          ? this.database.select().from(conversations).where(eq(conversations.id, config.conversationId)).get()
          : null;
        if (config.routingVersion === 1 && current?.coworkerId === config.coworkerId) continue;
        this.resetIntegrationRouting(integration.id);
      }
    });
  }

  /** Enforce one active connection per platform and coworker at every write boundary. */
  assertMessagingSlotAvailable(provider: "telegram" | "discord", coworkerId: unknown, selectedId?: string): void {
    if (typeof coworkerId !== "string" || !coworkerId) throw new Error("A coworker is required for this bot connection");
    const occupied = this.listIntegrations().some(integration =>
      integration.type === provider && integration.id !== selectedId &&
      (integration.status === "connected" || integration.status === "error") &&
      integration.config.coworkerId === coworkerId,
    );
    if (occupied) throw new Error(`This coworker already has a ${provider === "telegram" ? "Telegram" : "Discord"} connection. Edit or disconnect it before connecting another bot.`);
  }

  /** Preserve conflicting legacy records without silently choosing a user's bot. */
  migrateMessagingConnectionLimits(): void {
    this.transaction(() => {
      const groups = new Map<string, Integration[]>();
      for (const integration of this.listIntegrations()) {
        if ((integration.type !== "telegram" && integration.type !== "discord") ||
          (integration.status !== "connected" && integration.status !== "error")) continue;
        if (typeof integration.config.coworkerId !== "string") continue;
        const key = `${integration.type}:${integration.config.coworkerId}`;
        groups.set(key, [...(groups.get(key) ?? []), integration]);
      }
      for (const group of groups.values()) {
        if (group.length < 2) continue;
        for (const integration of group) {
          this.database.update(integrations).set({
            status: "disconnected",
            configJson: json({ ...integration.config, connectionLimitConflict: true }),
            updatedAt: now(),
          }).where(eq(integrations.id, integration.id)).run();
        }
      }
    });
  }

  /** A new pairing/owner gets fresh conversations; historical messages stay intact. */
  resetIntegrationRouting(integrationId: string): Integration {
    return this.transaction(() => {
      const integration = this.getIntegration(integrationId);
      if (integration.type !== "telegram" && integration.type !== "discord") throw new Error("This integration is not a bot connection");
      const config = integration.config;
      if (typeof config.coworkerId !== "string") throw new Error("The bot connection has no coworker");
      const conversation = this.createConversation({ coworkerId: config.coworkerId, title: `${integration.name} conversation` });
      this.database.update(integrations).set({
        configJson: json({ ...config, conversationId: conversation.id, routingVersion: 1,
          routingGeneration: (typeof config.routingGeneration === "number" ? config.routingGeneration : 0) + 1,
          topics: {}, threads: {}, lastThreads: {}, approvalEdits: {}, inboundMessages: {} }),
        updatedAt: now(),
      }).where(eq(integrations.id, integration.id)).run();
      return this.getIntegration(integration.id);
    });
  }

  upsertEmailIntegration(input: {
    name: string;
    mode: EmailIntegrationMode;
    credentialKey: string | null;
    fromAddress?: string;
  }): Integration {
    const existing = this.database
      .select()
      .from(integrations)
      .where(eq(integrations.type, "email"))
      .limit(1)
      .get();
    const timestamp = now();
    const config = { fromAddress: input.fromAddress ?? "" };
    if (existing) {
      this.database
        .update(integrations)
        .set({
          name: input.name,
          mode: input.mode,
          status: "connected",
          credentialKey: input.credentialKey,
          configJson: json(config),
          updatedAt: timestamp,
        })
        .where(eq(integrations.id, existing.id))
        .run();
      return this.getIntegration(existing.id);
    }
    const id = randomUUID();
    this.database
      .insert(integrations)
      .values({
        id,
        type: "email",
        name: input.name,
        mode: input.mode,
        status: "connected",
        credentialKey: input.credentialKey,
        configJson: json(config),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    return this.getIntegration(id);
  }

  getIntegration(id: string): Integration {
    const row = this.database.select().from(integrations).where(eq(integrations.id, id)).get();
    if (!row) throw new Error(`Integration ${id} was not found`);
    return integrationFromRow(row);
  }

  getEmailIntegration(): Integration | null {
    const row = this.database
      .select()
      .from(integrations)
      .where(eq(integrations.type, "email"))
      .limit(1)
      .get();
    return row ? integrationFromRow(row) : null;
  }

  getTelegramIntegration(id?: string): Integration | null {
    const rows = this.database
      .select()
      .from(integrations)
      .where(id ? and(eq(integrations.type, "telegram"), eq(integrations.id, id)) : eq(integrations.type, "telegram"))
      .limit(id ? 1 : 2)
      .all();
    return rows.length === 1 ? integrationFromRow(rows[0]!) : null;
  }

  upsertTelegramIntegration(input: {
    integrationId?: string;
    name: string;
    credentialKey: string | null;
    status: Integration["status"];
    config: Record<string, unknown>;
  }): Integration {
    const existing = input.integrationId
      ? this.database.select().from(integrations).where(and(eq(integrations.id, input.integrationId), eq(integrations.type, "telegram"))).get()
      : undefined;
    if (input.integrationId && !existing) throw new Error("The selected bot connection was not found");
    if (input.status === "connected" || input.status === "error") {
      this.assertMessagingSlotAvailable("telegram", input.config.coworkerId, input.integrationId);
    }
    const timestamp = now();
    const stableBotId = typeof input.config.botUserId === "string" || typeof input.config.botUserId === "number" ? String(input.config.botUserId) : typeof input.config.botUsername === "string" ? input.config.botUsername : null;
    if (stableBotId) {
      const duplicate = this.database.select().from(integrations).where(eq(integrations.type, "telegram")).all().find((row) => {
        const config = parseJson<Record<string, unknown>>(row.configJson, {});
        return row.id !== existing?.id && (
          String(config.botUserId ?? config.botUsername ?? "") === stableBotId ||
          (!config.botUserId && Boolean(config.botUsername) && config.botUsername === input.config.botUsername)
        );
      });
      if (duplicate) throw new Error(`Telegram bot ${stableBotId} is already configured`);
    }
    if (existing) {
      this.database
        .update(integrations)
        .set({
          name: input.name,
          mode: "bot",
          status: input.status,
          credentialKey: input.credentialKey,
          configJson: json(input.config),
          updatedAt: timestamp,
        })
        .where(eq(integrations.id, existing.id))
        .run();
      return this.getIntegration(existing.id);
    }
    const id = randomUUID();
    this.database
      .insert(integrations)
      .values({
        id,
        type: "telegram",
        name: input.name,
        mode: "bot",
        status: input.status,
        credentialKey: input.credentialKey,
        configJson: json(input.config),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    return this.getIntegration(id);
  }

  /** Shallow-merges a patch into the Telegram integration's config JSON. */
  updateTelegramIntegration(patch: {
    status?: Integration["status"];
    config?: Record<string, unknown>;
  }, integrationId?: string): Integration {
    const existing = this.getTelegramIntegration(integrationId);
    if (!existing) throw new Error("The Telegram integration is not configured");
    const status = patch.status ?? existing.status;
    const config = { ...existing.config, ...(patch.config ?? {}) };
    if (status === "connected" || status === "error") {
      this.assertMessagingSlotAvailable("telegram", config.coworkerId, existing.id);
    }
    this.database
      .update(integrations)
      .set({
        status: patch.status ?? existing.status,
        configJson: json({ ...existing.config, ...(patch.config ?? {}) }),
        updatedAt: now(),
      })
      .where(eq(integrations.id, existing.id))
      .run();
    return this.getIntegration(existing.id);
  }

  getDiscordIntegration(id?: string): Integration | null {
    const rows = this.database
      .select()
      .from(integrations)
      .where(id ? and(eq(integrations.type, "discord"), eq(integrations.id, id)) : eq(integrations.type, "discord"))
      .limit(id ? 1 : 2)
      .all();
    return rows.length === 1 ? integrationFromRow(rows[0]!) : null;
  }

  upsertDiscordIntegration(input: {
    integrationId?: string;
    name: string;
    credentialKey: string | null;
    status: Integration["status"];
    config: Record<string, unknown>;
  }): Integration {
    const existing = input.integrationId
      ? this.database.select().from(integrations).where(and(eq(integrations.id, input.integrationId), eq(integrations.type, "discord"))).get()
      : undefined;
    if (input.integrationId && !existing) throw new Error("The selected bot connection was not found");
    if (input.status === "connected" || input.status === "error") {
      this.assertMessagingSlotAvailable("discord", input.config.coworkerId, input.integrationId);
    }
    const timestamp = now();
    const stableBotId = typeof input.config.botUserId === "string" || typeof input.config.botUserId === "number" ? String(input.config.botUserId) : typeof input.config.botUsername === "string" ? input.config.botUsername : null;
    if (stableBotId) {
      const duplicate = this.database.select().from(integrations).where(eq(integrations.type, "discord")).all().find((row) => {
        const config = parseJson<Record<string, unknown>>(row.configJson, {});
        return row.id !== existing?.id && (
          String(config.botUserId ?? config.botUsername ?? "") === stableBotId ||
          (!config.botUserId && Boolean(config.botUsername) && config.botUsername === input.config.botUsername)
        );
      });
      if (duplicate) throw new Error(`Discord bot ${stableBotId} is already configured`);
    }
    if (existing) {
      this.database
        .update(integrations)
        .set({
          name: input.name,
          mode: "bot",
          status: input.status,
          credentialKey: input.credentialKey,
          configJson: json(input.config),
          updatedAt: timestamp,
        })
        .where(eq(integrations.id, existing.id))
        .run();
      return this.getIntegration(existing.id);
    }
    const id = randomUUID();
    this.database
      .insert(integrations)
      .values({
        id,
        type: "discord",
        name: input.name,
        mode: "bot",
        status: input.status,
        credentialKey: input.credentialKey,
        configJson: json(input.config),
        createdAt: timestamp,
        updatedAt: timestamp,
      })
      .run();
    return this.getIntegration(id);
  }

  updateDiscordIntegration(patch: {
    status?: Integration["status"];
    config?: Record<string, unknown>;
  }, integrationId?: string): Integration {
    const existing = this.getDiscordIntegration(integrationId);
    if (!existing) throw new Error("The Discord integration is not configured");
    const status = patch.status ?? existing.status;
    const config = { ...existing.config, ...(patch.config ?? {}) };
    if (status === "connected" || status === "error") {
      this.assertMessagingSlotAvailable("discord", config.coworkerId, existing.id);
    }
    this.database
      .update(integrations)
      .set({
        status: patch.status ?? existing.status,
        configJson: json({ ...existing.config, ...(patch.config ?? {}) }),
        updatedAt: now(),
      })
      .where(eq(integrations.id, existing.id))
      .run();
    return this.getIntegration(existing.id);
  }

  getSideEffect(key: string): { status: string; result: unknown } | null {
    const row = this.database
      .select({ status: sideEffects.status, resultJson: sideEffects.resultJson })
      .from(sideEffects)
      .where(eq(sideEffects.idempotencyKey, key))
      .get();
    return row
      ? { status: row.status, result: parseJson(row.resultJson, null) }
      : null;
  }

  startSideEffect(key: string, toolCallId: string): boolean {
    const result = this.database
      .insert(sideEffects)
      .values({ idempotencyKey: key, toolCallId, status: "RUNNING", createdAt: now() })
      .onConflictDoUpdate({
        target: sideEffects.idempotencyKey,
        set: { status: "RUNNING", resultJson: null, completedAt: null },
      })
      .run();
    return Number(result.changes) === 1;
  }

  finishSideEffect(key: string, status: "COMPLETED" | "FAILED", result: unknown): void {
    this.database
      .update(sideEffects)
      .set({ status, resultJson: json(result), completedAt: now() })
      .where(eq(sideEffects.idempotencyKey, key))
      .run();
  }
}
