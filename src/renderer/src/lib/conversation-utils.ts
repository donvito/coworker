import { EventType, type BaseEvent } from "@ag-ui/core";
import type { Conversation, Message, Task } from "@shared/contracts";

export interface LiveResponse {
  coworkerId: string;
  taskId: string;
  content: string;
  messageId?: string;
  activity?: Record<string, {name: string; done: boolean}>;
  status: "queued" | "running" | "failed";
  error?: string;
}

export interface ActivityGroup {
  name: string;
  count: number;
  done: boolean;
}

/** Folds consecutive calls to the same tool into one row and keeps only the latest rows. */
export function summarizeActivity(
  activity: LiveResponse["activity"],
  visibleGroups = 4,
): { earlierSteps: number; groups: ActivityGroup[] } {
  const groups: ActivityGroup[] = [];
  for (const step of Object.values(activity ?? {})) {
    const last = groups.at(-1);
    if (last?.name === step.name) {
      last.count += 1;
      last.done = step.done;
    } else {
      groups.push({ name: step.name, count: 1, done: step.done });
    }
  }
  const hidden = groups.slice(0, Math.max(0, groups.length - visibleGroups));
  return {
    earlierSteps: hidden.reduce((total, group) => total + group.count, 0),
    groups: groups.slice(hidden.length),
  };
}

export function updateLiveResponses(
  current: Record<string, LiveResponse>,
  input: { runId: string; coworkerId: string; taskId: string; event: BaseEvent },
): Record<string, LiveResponse> {
  const existing = current[input.runId] ?? {
    coworkerId: input.coworkerId,
    taskId: input.taskId,
    content: "",
    status: "queued" as const,
  };
  if (input.event.type === EventType.TEXT_MESSAGE_START) {
    return { ...current, [input.runId]: { ...existing, messageId: String(input.event["messageId"]), content: "", status: "running" } };
  }
  if ([EventType.TOOL_CALL_START, EventType.TOOL_CALL_END].includes(input.event.type as EventType.TOOL_CALL_START)) {
    const id = String(input.event["toolCallId"] ?? "tool");
    const activity = { ...existing.activity };
    activity[id] = { name: String(input.event["toolCallName"] ?? activity[id]?.name ?? "Tool"), done: input.event.type === EventType.TOOL_CALL_END };
    return { ...current, [input.runId]: { ...existing, activity, status: "running" } };
  }
  if (input.event.type === EventType.TEXT_MESSAGE_CONTENT && "delta" in input.event) {
    return {
      ...current,
      [input.runId]: {
        ...existing,
        content: existing.content + String(input.event.delta),
        status: "running",
      },
    };
  }
  if (input.event.type === EventType.RUN_STARTED) {
    return {
      ...current,
      [input.runId]: { ...existing, status: "running" },
    };
  }
  if (input.event.type === EventType.RUN_ERROR) {
    return {
      ...current,
      [input.runId]: {
        ...existing,
        status: "failed",
        error:
          "message" in input.event
            ? String(input.event.message)
            : "The coworker could not finish.",
      },
    };
  }
  return current;
}

export function filterConversations(
  conversations: Conversation[],
  tasks: Task[],
  messages: Message[],
  query: string,
): Conversation[] {
  const normalizedQuery = query.trim().toLocaleLowerCase();
  if (!normalizedQuery) return conversations;

  const searchableByConversation = new Map<string, string[]>();
  for (const task of tasks) {
    const values = searchableByConversation.get(task.threadId) ?? [];
    values.push(task.title, task.input, task.result ?? "", task.error ?? "");
    searchableByConversation.set(task.threadId, values);
  }
  for (const message of messages) {
    const values = searchableByConversation.get(message.conversationId) ?? [];
    values.push(message.content);
    searchableByConversation.set(message.conversationId, values);
  }

  return conversations.filter((conversation) =>
    [conversation.title, ...(searchableByConversation.get(conversation.id) ?? [])]
      .join("\n")
      .toLocaleLowerCase()
      .includes(normalizedQuery),
  );
}

export function messageDayKey(value: string | undefined, fallback = new Date()): string {
  const date = value ? new Date(value) : fallback;
  const valid = Number.isNaN(date.getTime()) ? fallback : date;
  return [
    valid.getFullYear(),
    String(valid.getMonth() + 1).padStart(2, "0"),
    String(valid.getDate()).padStart(2, "0"),
  ].join("-");
}

export function messageDayLabel(value: string | undefined, now = new Date()): string {
  const date = value ? new Date(value) : now;
  const valid = Number.isNaN(date.getTime()) ? now : date;
  const today = messageDayKey(now.toISOString(), now);
  const yesterdayDate = new Date(now);
  yesterdayDate.setDate(now.getDate() - 1);
  const key = messageDayKey(valid.toISOString(), now);
  if (key === today) return "Today";
  if (key === messageDayKey(yesterdayDate.toISOString(), now)) return "Yesterday";
  return valid.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: valid.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}
