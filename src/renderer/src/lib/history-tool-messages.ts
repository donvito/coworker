import type { AssistantMessage, ToolMessage } from "@ag-ui/core";
import type { ToolCall as StoredToolCall } from "@shared/contracts";
import { approvalPauseText } from "@shared/tool-result-status";

const taskPrefix = "history-task:";
const resultPrefix = "history-result:";

/** Messages rebuilt from saved tool calls, so past activity survives a restart. */
export function isHistoryToolMessageId(id: string): boolean {
  return id.startsWith(taskPrefix) || id.startsWith(resultPrefix);
}

export function historyTaskId(messageId: string): string | undefined {
  return messageId.startsWith(taskPrefix) ? messageId.slice(taskPrefix.length) : undefined;
}

function resultContent(call: StoredToolCall): string | null {
  const result = call.result as { error?: unknown; content?: unknown; __coworkerRichToolResult?: unknown } | null;
  if (call.status === "WAITING_FOR_APPROVAL") return approvalPauseText(call.toolName);
  if (call.status === "FAILED" || call.status === "DENIED") {
    // A rejected or cancelled approval leaves no error; its approval card holds the decision.
    if (typeof result?.error !== "string") return approvalPauseText(call.toolName);
    return JSON.stringify({ isError: true, error: result.error });
  }
  if (call.status !== "COMPLETED") return null;
  if (result?.__coworkerRichToolResult === true && Array.isArray(result.content)) {
    return result.content
      .filter((part: { type?: unknown }) => part.type === "text")
      .map((part: { text?: unknown }) => String(part.text ?? ""))
      .join("\n");
  }
  return JSON.stringify(call.result);
}

/**
 * One tool-only assistant message per task, followed by its results, each
 * timed by its first call so it sorts before that task's reply.
 */
export function historyToolMessages(
  calls: readonly StoredToolCall[],
  shownLive: ReadonlySet<string> = new Set(),
): { messages: Array<AssistantMessage | ToolMessage>; times: Map<string, string> } {
  const byTask = new Map<string, StoredToolCall[]>();
  for (const call of calls) {
    // Calls this surface streamed live are already on screen.
    if (shownLive.has(call.id)) continue;
    const group = byTask.get(call.taskId);
    if (group) group.push(call);
    else byTask.set(call.taskId, [call]);
  }
  const messages: Array<AssistantMessage | ToolMessage> = [];
  const times = new Map<string, string>();
  for (const [taskId, group] of byTask) {
    const id = `${taskPrefix}${taskId}`;
    const time = group[0]!.createdAt;
    times.set(id, time);
    messages.push({
      id,
      role: "assistant",
      content: "",
      toolCalls: group.map((call) => ({
        id: call.id,
        type: "function" as const,
        function: { name: call.toolName, arguments: JSON.stringify(call.arguments ?? {}) },
      })),
    });
    for (const call of group) {
      const content = resultContent(call);
      if (content === null) continue;
      const resultId = `${resultPrefix}${call.id}`;
      times.set(resultId, call.completedAt ?? time);
      messages.push({ id: resultId, role: "tool", toolCallId: call.id, content });
    }
  }
  return { messages, times };
}

type AnyMessage = { id: string; role: string };

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The saved calls this surface streamed live. The gateway saves a call as
 * `sha256(taskId + "\0" + toolCallId)`; live calls come from recent tasks, so
 * tasks are checked newest first until every live call is found.
 */
export async function savedToolCallIds(
  calls: readonly Pick<StoredToolCall, "id" | "taskId">[],
  liveToolCallIds: readonly string[],
): Promise<Set<string>> {
  const savedByTask = new Map<string, Set<string>>();
  for (const call of calls) {
    const ids = savedByTask.get(call.taskId);
    if (ids) ids.add(call.id);
    else savedByTask.set(call.taskId, new Set([call.id]));
  }
  // Providers may reuse a call id across turns, so each live occurrence matches one saved call.
  const remaining = new Map<string, number>();
  for (const id of liveToolCallIds) remaining.set(id, (remaining.get(id) ?? 0) + 1);
  const found = new Set<string>();
  for (const [taskId, saved] of [...savedByTask].reverse()) {
    if (remaining.size === 0) break;
    const candidates = [...remaining.keys()];
    const hashes = await Promise.all(candidates.map((id) => sha256Hex(`${taskId}\0${id}`)));
    hashes.forEach((hash, index) => {
      if (!saved.has(hash)) return;
      found.add(hash);
      const id = candidates[index]!;
      const left = remaining.get(id)! - 1;
      if (left > 0) remaining.set(id, left);
      else remaining.delete(id);
    });
  }
  return found;
}

/**
 * Reseeds a cached chat with freshly loaded history in stored order: saved
 * activity replaces earlier saved activity, and messages only this surface
 * has seen stay right after the stored message they followed.
 */
export function mergeHistoryIntoLive<M extends AnyMessage>(live: readonly M[], initial: readonly M[]): M[] {
  const initialIds = new Set(initial.map((message) => message.id));
  const after = new Map<string, M[]>();
  let anchor = "";
  for (const message of live) {
    if (isHistoryToolMessageId(message.id)) continue;
    if (initialIds.has(message.id)) {
      anchor = message.id;
      continue;
    }
    const group = after.get(anchor);
    if (group) group.push(message);
    else after.set(anchor, [message]);
  }
  const liveById = new Map(live.map((message) => [message.id, message]));
  return [
    ...(after.get("") ?? []),
    ...initial.flatMap((message) => [
      isHistoryToolMessageId(message.id) ? message : (liveById.get(message.id) ?? message),
      ...(after.get(message.id) ?? []),
    ]),
  ];
}
