import {
  AbstractAgent,
  EventType,
  type AgentCapabilities,
  type AgentConfig,
  type AgentSubscriber,
  type BaseEvent,
  type RunAgentInput,
} from "@ag-ui/client";
import { Observable } from "rxjs";
import { isHistoryToolMessageId } from "../lib/history-tool-messages";

function compactImageHistory(fullInput: RunAgentInput): RunAgentInput {
  // Activity rebuilt from saved tool calls is display-only.
  const input = {
    ...fullInput,
    messages: fullInput.messages.filter((message) => !isHistoryToolMessageId(message.id)),
  };
  let latestUserIndex = -1;
  for (let index = input.messages.length - 1; index >= 0; index -= 1) {
    if (input.messages[index]?.role === "user") {
      latestUserIndex = index;
      break;
    }
  }
  return {
    ...input,
    messages: input.messages.map((message, index) => {
      if (
        index === latestUserIndex ||
        message.role !== "user" ||
        !Array.isArray(message.content)
      ) {
        return message;
      }
      const content = message.content.filter((part) => part.type !== "image");
      return {
        ...message,
        content: content.length > 0 ? content : "[Image attached in an earlier message]",
      };
    }),
  };
}

export class IpcCoworkerAgent extends AbstractAgent {
  private readonly observedSequences = new Map<string, number>();
  private activeRunId: string | null = null;

  /** True while a run started from this surface is still streaming events. */
  get isStreaming(): boolean {
    return this.activeRunId !== null;
  }

  /** Whether an AG-UI run is already being rendered by this agent instance. */
  ownsRun(runId: string, sequence?: number): boolean {
    return this.activeRunId === runId ||
      (sequence !== undefined && sequence <= (this.observedSequences.get(runId) ?? -1));
  }

  constructor(
    readonly coworkerId: string,
    config: AgentConfig = {},
  ) {
    super({
      ...config,
      agentId: config.agentId ?? coworkerId,
      threadId: config.threadId ?? `coworker:${coworkerId}`,
      description: config.description ?? "Local Pi coworker",
    });
  }

  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.activeRunId = input.runId;
      const unsubscribe = window.coworker.events.subscribe((message) => {
        if (
          message.type !== "agent.event" ||
          message.coworkerId !== this.coworkerId ||
          message.runId !== input.runId
        ) {
          return;
        }
        if (message.sequence !== undefined) this.observedSequences.set(input.runId, message.sequence);
        subscriber.next(message.event);
        if (
          message.event.type === EventType.RUN_FINISHED ||
          message.event.type === EventType.RUN_ERROR
        ) {
          this.activeRunId = null;
          subscriber.complete();
        }
      });
      void window.coworker.agents
        .run({ coworkerId: this.coworkerId, input: compactImageHistory(input) })
        .catch((error) => {
          this.activeRunId = null;
          subscriber.error(error);
        });
      return () => unsubscribe();
    });
  }

  /** Approvals settle in SQLite, the authoritative store, rather than through
   * AG-UI's resume protocol, so a decided interrupt would otherwise reject every
   * later run on this thread. Clearing them loses no safety: executeApproval
   * still refuses any tool call without an APPROVED row in the database. */
  protected override async onInitialize(
    input: RunAgentInput,
    subscribers: AgentSubscriber[],
  ): Promise<void> {
    this.pendingInterrupts = [];
    await super.onInitialize(input, subscribers);
  }

  override abortRun(): void {
    if (this.activeRunId) {
      void window.coworker.agents.abort(this.coworkerId, this.activeRunId);
    }
    super.abortRun();
  }

  override clone(): IpcCoworkerAgent {
    return this; // One application-owned agent per conversation; view mounts do not own its run.
  }

  override async getCapabilities(): Promise<AgentCapabilities> {
    return {
      identity: {
        name: this.description,
        type: "pi",
        provider: "local",
        version: "1",
      },
      transport: {
        streaming: true,
        websocket: false,
        httpBinary: false,
        pushNotifications: false,
        resumable: false,
      },
      tools: {
        supported: true,
        parallelCalls: false,
        clientProvided: false,
      },
      humanInTheLoop: {
        supported: true,
        approvals: true,
        interventions: false,
        feedback: false,
        interrupts: true,
        approveWithEdits: true,
      },
      execution: {
        codeExecution: false,
        sandboxed: false,
      },
      multimodal: {
        input: {
          image: true,
        },
      },
    };
  }
}
