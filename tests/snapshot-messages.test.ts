import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoworkerDatabase } from "@main/db/database";

const temporaryPaths: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("snapshot messages", () => {
  it("keeps the newest messages, oldest first, when over the limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "coworker-snapshot-messages-"));
    temporaryPaths.push(root);
    const database = new CoworkerDatabase(join(root, "coworker.db"));
    try {
      const ava = database.createCoworker(
        {
          name: "Ava",
          role: "Ava specialist",
          systemPrompt: "You are Ava.",
          modelProvider: "demo",
          modelName: "faux-1",
          enabledTools: [],
        },
        join(root, "ava"),
      );
      vi.useFakeTimers();
      ["first", "second", "third"].forEach((content, index) => {
        vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 0, index)));
        database.addMessage({ coworkerId: ava.id, taskId: null, role: "assistant", content });
      });
      expect(database.listAllMessages(2).map((message) => message.content)).toEqual(["second", "third"]);
      expect(database.listAllMessages().map((message) => message.content)).toEqual([
        "first",
        "second",
        "third",
      ]);
    } finally {
      database.close();
    }
  });
});
