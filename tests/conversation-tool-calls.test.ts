import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CoworkerDatabase } from "@main/db/database";

const temporaryPaths: string[] = [];
afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("listConversationToolCalls", () => {
  it("returns only the tool calls of tasks in that conversation, oldest first", async () => {
    const root = await mkdtemp(join(tmpdir(), "coworker-tool-history-"));
    temporaryPaths.push(root);
    const database = new CoworkerDatabase(join(root, "coworker.db"));
    const coworker = database.createCoworker(
      { name: "Ava", role: "General", systemPrompt: "Help.", modelProvider: "demo", modelName: "faux-1", enabledTools: [] },
      join(root, "ava"),
    );
    const [defaultConversation] = database.listConversations(coworker.id);
    const other = database.createConversation({ coworkerId: coworker.id, title: "Other" });
    const first = database.createTask({ coworkerId: coworker.id, title: "One", input: "one", threadId: defaultConversation!.id });
    const second = database.createTask({ coworkerId: coworker.id, title: "Two", input: "two", threadId: other.id });
    database.createToolCall({ taskId: first.id, coworkerId: coworker.id, toolName: "files.read", arguments: {}, idempotencyKey: "a" });
    database.createToolCall({ taskId: second.id, coworkerId: coworker.id, toolName: "web.search", arguments: {}, idempotencyKey: "b" });
    database.createToolCall({ taskId: first.id, coworkerId: coworker.id, toolName: "files.write", arguments: {}, idempotencyKey: "c" });

    expect(database.listConversationToolCalls(defaultConversation!.id).map((call) => call.toolName)).toEqual([
      "files.read",
      "files.write",
    ]);
    expect(database.listConversationToolCalls(other.id).map((call) => call.toolName)).toEqual(["web.search"]);
    database.close?.();
  });
});
