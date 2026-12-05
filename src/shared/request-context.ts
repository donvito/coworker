import type { Task } from "./contracts";

export interface RequestContext {
  channel: "discord" | "telegram" | "local" | null;
  source: Task["source"];
  originatingIntegrationId?: string;
  eligibleConnections?: Array<{ id: string; name: string; destination: string }>;
  /** True when this coworker is the user's primary (orchestrating) coworker. */
  isPrimaryCoworker?: boolean;
  /** Present for the primary coworker only: who else is on the team. */
  teamRoster?: Array<{ id: string; name: string; role: string; tags: string[]; description: string | null }>;
  /** Present when the user switched this coworker to work on the app's shared computer. */
  workMode?: "shared-computer";
  /** One-line reminder sent with workMode so smaller models load computer-use and ask when the place is unclear. */
  workModeNote?: string;
}

export const sharedComputerWorkModeNote =
  'Shared computer mode is on: load the computer-use skill. Bare "locally" means the local workspace: use it without asking, unless the task needs shell commands (the workspace has no shell; skill scripts still run there), then ask whether to use the shared computer. If the user says "my computer" or "my machine" without choosing a place, first ask, before any tool call: "I can\'t use your own computer. Should I do this on my shared computer or in my local workspace?" Never offer the user\'s machine as a choice.';

/** Decode persisted transport identity, never message text or paired accounts.
 * Local covers desktop and CLI. This is context, not an authorization signal.
 */
export function requestContextForTask(
  task: Pick<Task, "sourceMessageId" | "source">,
): RequestContext {
  const parts = task.sourceMessageId?.split(":") ?? [];
  const namespace = parts[0];
  const channel = namespace === "discord" || namespace === "telegram"
    ? namespace
    : task.sourceMessageId || task.source === "manual" ? "local" : null;
  return {
    channel,
    source: task.source,
    ...(parts.length >= 3 && (namespace === "telegram" || namespace === "discord") ? { originatingIntegrationId: parts[1] } : {}),
  };
}

export function formatRequestContext(context?: RequestContext): string {
  return context
    ? `Current request context (transport metadata):\n${JSON.stringify(context)}`
    : "";
}
