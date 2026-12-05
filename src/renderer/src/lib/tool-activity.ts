import type { IconName } from "../components/Icon";

/** `approval`: paused for the user, not done yet. `skipped`: the user declined or the approval expired. `retried`: failed, then a later attempt succeeded. */
export type ToolStepState = "running" | "approval" | "skipped" | "done" | "failed" | "retried";

export interface ToolStep {
  id: string;
  name: string;
  arguments?: unknown;
  state: ToolStepState;
  error?: string;
}

interface StepCopy {
  /** Shown while the step runs, e.g. "Reading a file". */
  doing: string;
  /** Shown once it finished, e.g. "Read a file". */
  done: string;
  /** Plural past tense used in the summary, e.g. "Read {n} files". */
  many: string;
  icon: IconName;
}

const stepCopy: Record<string, StepCopy> = {
  "files.read": { doing: "Reading a file", done: "Read a file", many: "Read {n} files", icon: "file" },
  "files.list": { doing: "Looking through files", done: "Looked through files", many: "Looked through files {n}×", icon: "folder" },
  "files.roots": { doing: "Checking folders", done: "Checked folders", many: "Checked folders {n}×", icon: "folder" },
  "files.write": { doing: "Writing a file", done: "Wrote a file", many: "Wrote {n} files", icon: "file" },
  "files.edit": { doing: "Editing a file", done: "Edited a file", many: "Edited {n} files", icon: "file" },
  "folders.list": { doing: "Checking shared folders", done: "Checked shared folders", many: "Checked shared folders {n}×", icon: "folder" },
  "folders.read": { doing: "Reading a shared folder file", done: "Read a shared folder file", many: "Read {n} shared folder files", icon: "folder" },
  "web.search": { doing: "Searching the web", done: "Searched the web", many: "Searched the web {n}×", icon: "search" },
  "browser.start_session": { doing: "Opening the browser", done: "Opened the browser", many: "Opened the browser {n}×", icon: "monitor" },
  "browser.act": { doing: "Using the browser", done: "Used the browser", many: "Took {n} browser actions", icon: "monitor" },
  "browser.inspect": { doing: "Looking at the page", done: "Looked at the page", many: "Looked at pages {n}×", icon: "monitor" },
  "browser.close": { doing: "Closing the browser", done: "Closed the browser", many: "Closed the browser {n}×", icon: "monitor" },
  "computer.start_session": { doing: "Starting the shared computer", done: "Started the shared computer", many: "Started the shared computer {n}×", icon: "monitor" },
  "computer.act": { doing: "Using the shared computer", done: "Used the shared computer", many: "Took {n} actions on the shared computer", icon: "monitor" },
  "computer.execute": { doing: "Running a command", done: "Ran a command", many: "Ran {n} commands", icon: "monitor" },
  "computer.screenshot": { doing: "Looking at the screen", done: "Looked at the screen", many: "Looked at the screen {n}×", icon: "monitor" },
  "computer.read_file": { doing: "Reading a file on the shared computer", done: "Read a file on the shared computer", many: "Read {n} files on the shared computer", icon: "file" },
  "computer.write_file": { doing: "Writing a file on the shared computer", done: "Wrote a file on the shared computer", many: "Wrote {n} files on the shared computer", icon: "file" },
  "computer.list_files": { doing: "Looking through files on the shared computer", done: "Looked through files on the shared computer", many: "Looked through shared computer files {n}×", icon: "folder" },
  "computer.upload_file": { doing: "Copying a file to the shared computer", done: "Copied a file to the shared computer", many: "Copied {n} files to the shared computer", icon: "download" },
  "computer.download_file": { doing: "Copying a file from the shared computer", done: "Copied a file from the shared computer", many: "Copied {n} files from the shared computer", icon: "download" },
  "skills.read": { doing: "Getting instructions", done: "Got instructions", many: "Got instructions {n}×", icon: "spark" },
  "skills.run": { doing: "Running a helper script", done: "Ran a helper script", many: "Ran {n} helper scripts", icon: "spark" },
  "coworkers.list": { doing: "Checking the team", done: "Checked the team", many: "Checked the team {n}×", icon: "people" },
  "coworkers.activity": { doing: "Checking on teammates", done: "Checked on teammates", many: "Checked on teammates {n}×", icon: "people" },
  "coworkers.send_message": { doing: "Messaging a teammate", done: "Messaged a teammate", many: "Sent {n} messages to teammates", icon: "people" },
  "email.create_draft": { doing: "Drafting an email", done: "Drafted an email", many: "Drafted {n} emails", icon: "send" },
  "email.send": { doing: "Sending an email", done: "Sent an email", many: "Sent {n} emails", icon: "send" },
  "discord.send": { doing: "Sending a Discord message", done: "Sent a Discord message", many: "Sent {n} Discord messages", icon: "send" },
  "telegram.send": { doing: "Sending a Telegram message", done: "Sent a Telegram message", many: "Sent {n} Telegram messages", icon: "send" },
  "documents.export": { doing: "Exporting a document", done: "Exported a document", many: "Exported {n} documents", icon: "file" },
  "invoice.create": { doing: "Creating an invoice", done: "Created an invoice", many: "Created {n} invoices", icon: "file" },
  "schedules.create": { doing: "Setting up a schedule", done: "Set up a schedule", many: "Set up {n} schedules", icon: "clock" },
  "chat.attach_images": { doing: "Attaching images", done: "Attached images", many: "Attached images {n}×", icon: "file" },
};

/** Model providers see `files_read`; the app uses `files.read`. */
export function canonicalToolName(name: string): string {
  if (name.includes(".")) return name;
  const underscore = name.indexOf("_");
  return underscore > 0 ? `${name.slice(0, underscore)}.${name.slice(underscore + 1)}` : name;
}

function fallbackCopy(name: string): StepCopy {
  const words = canonicalToolName(name).replace(/[._-]+/g, " ").trim() || "tool";
  return { doing: `Working (${words})`, done: `Finished a step (${words})`, many: `Finished {n} steps (${words})`, icon: "tool" };
}

function copyFor(name: string): StepCopy {
  return stepCopy[canonicalToolName(name)] ?? fallbackCopy(name);
}

export function parseToolArguments(value: unknown): Record<string, unknown> {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return {};
    }
  }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}

function shorten(text: string, max = 80): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > max ? `${single.slice(0, max - 1)}…` : single;
}

/** A short human detail for a step, such as the file name or search query. */
export function stepDetail(step: Pick<ToolStep, "name" | "arguments">): string | undefined {
  const args = parseToolArguments(step.arguments);
  const name = canonicalToolName(step.name);
  if (name === "skills.read" && typeof args["name"] === "string") return `${args["name"]} skill`;
  if (name === "computer.execute" && typeof args["command"] === "string") return shorten(args["command"]);
  for (const key of ["query", "path", "sourcePath", "url", "subject", "name", "client", "to"]) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) {
      return shorten(key === "path" || key === "sourcePath" ? (value.split(/[\\/]/).filter(Boolean).at(-1) ?? value) : value);
    }
  }
  return undefined;
}

export function stepLabel(step: Pick<ToolStep, "name" | "state">): string {
  const copy = copyFor(step.name);
  if (step.state === "running") return `${copy.doing}…`;
  if (step.state === "approval") return `Waiting for your approval: ${lowerFirst(copy.doing)}`;
  if (step.state === "skipped") return `Skipped: ${lowerFirst(copy.doing)}`;
  if (step.state === "failed") return `Couldn't finish: ${lowerFirst(copy.doing)}`;
  if (step.state === "retried") return `Tried again after a problem: ${lowerFirst(copy.doing)}`;
  return copy.done;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

export function stepIcon(name: string): IconName {
  return copyFor(name).icon;
}

export interface ActivitySummary {
  /** One-line headline for the collapsed view. */
  headline: string;
  /** Plain-language breakdown, e.g. "Read 3 files · Searched the web 2×". */
  breakdown: string;
  running: boolean;
  failed: number;
  total: number;
}

/** Turns a run's tool calls into the one line a person scans to see progress. */
export function summarizeSteps(steps: readonly ToolStep[]): ActivitySummary {
  const counts = new Map<string, number>();
  for (const step of steps) {
    if (step.state !== "done") continue;
    const key = canonicalToolName(step.name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const breakdown = [...counts.entries()]
    .map(([name, count]) => {
      const copy = copyFor(name);
      return count === 1 ? copy.done : copy.many.replace("{n}", String(count));
    })
    .join(" · ");
  const current = [...steps].reverse().find((step) => step.state === "running" || step.state === "approval");
  const failed = steps.filter((step) => step.state === "failed").length;
  const total = steps.length;
  const headline = current
    ? stepLabel(current)
    : total === 1 && steps[0]
      ? stepLabel(steps[0])
      : `Finished ${total} steps`;
  return { headline, breakdown, running: current?.state === "running", failed, total };
}

export interface ActivityRuns<Call> {
  /** Tool calls of one stretch of work, keyed by the message where the stretch starts. */
  runs: Map<string, Call[]>;
  /** Tool-only assistant messages folded into an earlier stretch. */
  folded: Set<string>;
}

/**
 * Groups the tool calls the coworker makes between two things a person reads
 * (a user message or a reply with text) so they show as one activity block.
 */
export function collectActivityRuns<M extends { id: string; role: string }, Call>(
  messages: readonly M[],
  read: { toolCalls: (message: M) => readonly Call[]; hasVisibleContent: (message: M) => boolean },
): ActivityRuns<Call> {
  const runs = new Map<string, Call[]>();
  const folded = new Set<string>();
  let current: Call[] | null = null;
  for (const message of messages) {
    if (message.role === "user") {
      current = null;
      continue;
    }
    if (message.role !== "assistant") continue;
    const calls = [...read.toolCalls(message)];
    const visible = read.hasVisibleContent(message);
    if (visible) current = null;
    if (calls.length === 0) continue;
    if (current && !visible) {
      current.push(...calls);
      folded.add(message.id);
    } else {
      current = calls;
      runs.set(message.id, current);
    }
  }
  return { runs, folded };
}
