// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ToolActivity } from "@renderer/components/ToolActivity";
import {
  canonicalToolName,
  collectActivityRuns,
  stepDetail,
  stepLabel,
  summarizeSteps,
  type ToolStep,
} from "@renderer/lib/tool-activity";
import { approvalPauseText, isApprovalPauseResult } from "@shared/tool-result-status";

afterEach(cleanup);

const steps: ToolStep[] = [
  { id: "1", name: "skills.read", arguments: '{"name":"pdf"}', state: "done" },
  { id: "2", name: "files_read", arguments: '{"path":"/work/notes/plan.md"}', state: "done" },
  { id: "3", name: "files.read", arguments: "{}", state: "done" },
  { id: "4", name: "web.search", arguments: { query: "acme pricing" }, state: "running" },
];

describe("tool activity copy", () => {
  it("describes steps in plain language instead of tool names", () => {
    expect(canonicalToolName("email_create_draft")).toBe("email.create_draft");
    expect(stepDetail(steps[0]!)).toBe("pdf skill");
    expect(stepDetail(steps[1]!)).toBe("plan.md");
    expect(summarizeSteps(steps)).toEqual({
      headline: "Searching the web…",
      breakdown: "Got instructions · Read 2 files",
      running: true,
      failed: 0,
      total: 4,
    });
    expect(summarizeSteps(steps.map((step) => ({ ...step, state: "done" as const }))).headline).toBe(
      "Finished 4 steps",
    );
    expect(summarizeSteps([{ id: "x", name: "acme.sync_all", state: "done" }]).headline).toBe(
      "Finished a step (acme sync all)",
    );
  });

  it("never describes failed, running, or paused actions as done", () => {
    const summary = summarizeSteps([
      { id: "1", name: "files.read", state: "done" },
      { id: "2", name: "files.write", state: "failed", error: "Disk full" },
      { id: "3", name: "email.send", state: "approval" },
    ]);
    expect(summary.breakdown).toBe("Read a file");
    expect(summary.headline).toBe("Waiting for your approval: sending an email");
    expect(summary.running).toBe(false);
    expect(stepLabel({ name: "files.write", state: "failed" })).toBe("Couldn't finish: writing a file");
    expect(stepLabel({ name: "email.send", state: "skipped" })).toBe("Skipped: sending an email");
    expect(stepLabel({ name: "files.read", state: "retried" })).toBe("Tried again after a problem: reading a file");
    const retried = summarizeSteps([
      { id: "a", name: "files.read", state: "retried", error: "Not found" },
      { id: "b", name: "files.read", state: "done" },
    ]);
    expect(retried.failed).toBe(0);
    expect(retried.breakdown).toBe("Read a file");
    expect(isApprovalPauseResult(approvalPauseText("email.send"))).toBe(true);
    expect(isApprovalPauseResult("Email sent")).toBe(false);
  });

  it("folds tool-only messages into the stretch of work they belong to", () => {
    const messages = [
      { id: "u1", role: "user", calls: [], text: "go" },
      { id: "a1", role: "assistant", calls: ["c1"], text: "Let me check." },
      { id: "t1", role: "tool", calls: [], text: "" },
      { id: "a2", role: "assistant", calls: ["c2", "c3"], text: "" },
      { id: "a3", role: "assistant", calls: [], text: "Done." },
      { id: "a4", role: "assistant", calls: ["c4"], text: "" },
    ];
    const { runs, folded } = collectActivityRuns(messages, {
      toolCalls: (message) => message.calls,
      hasVisibleContent: (message) => message.text.length > 0,
    });
    expect([...runs.entries()]).toEqual([
      ["a1", ["c1", "c2", "c3"]],
      ["a4", ["c4"]],
    ]);
    expect([...folded]).toEqual(["a2"]);
  });
});

describe("ToolActivity", () => {
  it("collapses many steps into one line and keeps outcomes visible", () => {
    const { container } = render(
      <ToolActivity steps={steps}>
        <div>Invoice card</div>
      </ToolActivity>,
    );
    const details = container.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(container.querySelector("summary strong")?.textContent).toBe("Searching the web…");
    expect(screen.getByText("4 steps")).toBeTruthy();
    expect(screen.getByText("Invoice card")).toBeTruthy();
    expect(screen.queryByText(/skills\.read|files_read/)).toBeNull();
    expect(screen.getByText("plan.md")).toBeTruthy();
  });

  it("flags failed steps with their error", () => {
    render(
      <ToolActivity
        steps={[
          { id: "1", name: "files.read", state: "done" },
          { id: "2", name: "email.send", state: "failed", error: "SMTP is not configured" },
        ]}
      />,
    );
    expect(screen.getByText("1 problem")).toBeTruthy();
    expect(screen.getByText("SMTP is not configured")).toBeTruthy();
  });
});

describe("historyToolMessages", () => {
  const base = { coworkerId: "w", idempotencyKey: "k", completedAt: null };
  it("rebuilds saved calls as one tool-only message per task with results", async () => {
    const { historyToolMessages, historyTaskId, isHistoryToolMessageId } = await import(
      "@renderer/lib/history-tool-messages"
    );
    const { messages, times } = historyToolMessages([
      { ...base, id: "c1", taskId: "t1", toolName: "files.write", arguments: { path: "a.txt" }, result: { path: "a.txt" }, status: "COMPLETED", createdAt: "2026-01-01T00:00:01Z" },
      { ...base, id: "c2", taskId: "t1", toolName: "files.read", arguments: {}, result: { error: "missing" }, status: "FAILED", createdAt: "2026-01-01T00:00:02Z" },
      { ...base, id: "c3", taskId: "t2", toolName: "email.send", arguments: {}, result: null, status: "WAITING_FOR_APPROVAL", createdAt: "2026-01-01T00:00:03Z" },
      { ...base, id: "c4", taskId: "t2", toolName: "web.search", arguments: {}, result: null, status: "RUNNING", createdAt: "2026-01-01T00:00:04Z" },
    ]);
    expect(messages.map((message) => message.id)).toEqual([
      "history-task:t1",
      "history-result:c1",
      "history-result:c2",
      "history-task:t2",
      "history-result:c3",
    ]);
    expect(messages[0]).toMatchObject({ role: "assistant", toolCalls: [{ id: "c1" }, { id: "c2" }] });
    expect(messages[1]).toMatchObject({ role: "tool", toolCallId: "c1", content: '{"path":"a.txt"}' });
    expect(JSON.parse((messages[2] as { content: string }).content)).toEqual({ isError: true, error: "missing" });
    expect(isApprovalPauseResult((messages[4] as { content: string }).content)).toBe(true);
    expect(times.get("history-task:t2")).toBe("2026-01-01T00:00:03Z");
    expect(historyTaskId("history-task:t2")).toBe("t2");
    expect(isHistoryToolMessageId("history-result:c1")).toBe(true);
    expect(isHistoryToolMessageId("m1")).toBe(false);
  });
});

describe("mergeHistoryIntoLive", () => {
  it("keeps stored order, refreshes saved activity, and keeps live-only messages after their anchor", async () => {
    const { mergeHistoryIntoLive } = await import("@renderer/lib/history-tool-messages");
    const live = [
      { id: "u1", role: "user" },
      { id: "a-live", role: "assistant" },
      { id: "r-live", role: "tool" },
      { id: "a1", role: "assistant" },
      { id: "history-result:old", role: "tool", content: "stale" },
      { id: "u-unsaved", role: "user" },
    ];
    const initial = [
      { id: "u0", role: "user" },
      { id: "history-task:t0", role: "assistant" },
      { id: "a0", role: "assistant" },
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "history-task:t2", role: "assistant" },
      { id: "history-result:old", role: "tool", content: "fresh" },
      { id: "a2", role: "assistant" },
    ];
    const merged = mergeHistoryIntoLive(live, initial);
    expect(merged.map((message) => message.id)).toEqual([
      "u0",
      "history-task:t0",
      "a0",
      "u1",
      "a-live",
      "r-live",
      "a1",
      "u-unsaved",
      "history-task:t2",
      "history-result:old",
      "a2",
    ]);
    expect(merged.find((message) => message.id === "history-result:old")).toMatchObject({ content: "fresh" });
  });

  it("derives the ids the gateway saves live calls under", async () => {
    const { createHash } = await import("node:crypto");
    const { savedToolCallIds } = await import("@renderer/lib/history-tool-messages");
    const expected = createHash("sha256").update("task-1\0call-9").digest("hex");
    const other = createHash("sha256").update("task-0\0call-1").digest("hex");
    expect(
      await savedToolCallIds(
        [
          { id: other, taskId: "task-0" },
          { id: expected, taskId: "task-1" },
          { id: "unrelated", taskId: "task-1" },
        ],
        ["call-9", "call-1"],
      ),
    ).toEqual(new Set([expected, other]));
    const reused = createHash("sha256").update("task-0\0call-9").digest("hex");
    expect(
      await savedToolCallIds(
        [
          { id: reused, taskId: "task-0" },
          { id: expected, taskId: "task-1" },
        ],
        ["call-9", "call-9"],
      ),
    ).toEqual(new Set([expected, reused]));
  });

  it("leaves out calls already shown live", async () => {
    const { historyToolMessages } = await import("@renderer/lib/history-tool-messages");
    const call = { coworkerId: "w", idempotencyKey: "k", completedAt: null, taskId: "t", toolName: "files.read", arguments: {}, result: {}, status: "COMPLETED" as const, createdAt: "2026-01-01T00:00:00Z" };
    const { messages } = historyToolMessages([{ ...call, id: "a" }, { ...call, id: "b" }], new Set(["a"]));
    expect(messages.map((message) => message.id)).toEqual(["history-task:t", "history-result:b"]);
  });
});
