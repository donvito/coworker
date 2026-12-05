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
): { messages: Array<AssistantMessage | ToolMessage>; times: Map<string, string> } {
  const byTask = new Map<string, StoredToolCall[]>();
  for (const call of calls) {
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

type AnyMessage = { id: string; role: string; toolCalls?: ReadonlyArray<{ function: { name: string; arguments: string } }>; toolCallId?: string };

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function callSignature(call: { function: { name: string; arguments: string } }): string {
  let args: unknown = call.function.arguments;
  try {
    args = JSON.parse(call.function.arguments);
  } catch {
    // Keep unparsable arguments as text.
  }
  return `${call.function.name.replace(/_/g, ".")}\0${stable(args)}`;
}

/**
 * Reseeds a cached chat with freshly loaded history: saved activity replaces
 * earlier saved activity, is dropped where the same calls were already shown
 * live, and sits before the stored message that followed it.
 */
export function mergeHistoryIntoLive<M extends AnyMessage>(live: readonly M[], initial: readonly M[]): M[] {
  const base = live.filter((message) => !isHistoryToolMessageId(message.id));
  const liveCalls = new Map<string, number>();
  for (const message of base) {
    for (const call of message.toolCalls ?? []) {
      const signature = callSignature(call);
      liveCalls.set(signature, (liveCalls.get(signature) ?? 0) + 1);
    }
  }
  const shownLive = new Set<string>();
  for (const message of initial) {
    if (!message.id.startsWith(taskPrefix) || !message.toolCalls?.length) continue;
    const signatures = message.toolCalls.map(callSignature);
    const needed = new Map<string, number>();
    for (const signature of signatures) needed.set(signature, (needed.get(signature) ?? 0) + 1);
    if ([...needed].every(([signature, count]) => (liveCalls.get(signature) ?? 0) >= count)) {
      for (const [signature, count] of needed) liveCalls.set(signature, liveCalls.get(signature)! - count);
      shownLive.add(message.id);
    }
  }
  const skippedCallIds = new Set(
    initial
      .filter((message) => shownLive.has(message.id))
      .flatMap((message) => (message.toolCalls ?? []).map((call) => (call as { id?: string }).id)),
  );
  const known = new Set(base.map((message) => message.id));
  const before = new Map<string, M[]>();
  const leftover: M[] = [];
  let pending: M[] = [];
  for (const message of initial) {
    if (isHistoryToolMessageId(message.id)) {
      if (shownLive.has(message.id) || (message.toolCallId && skippedCallIds.has(message.toolCallId))) continue;
      pending.push(message);
    } else if (known.has(message.id)) {
      if (pending.length) before.set(message.id, pending);
      pending = [];
    } else {
      leftover.push(...pending, message);
      pending = [];
    }
  }
  return [...base.flatMap((message) => [...(before.get(message.id) ?? []), message]), ...leftover, ...pending];
}
