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
