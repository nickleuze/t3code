import {
  isDelegatedAppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type ServerSettings as ServerSettingsContract,
  type ThreadId,
} from "@t3tools/contracts";
import { resolvePromptSuggestionModelSelection } from "@t3tools/shared/serverSettings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";

const MAX_PROMPT_SUGGESTIONS = 256;
const PROMPT_SUGGESTION_TIMEOUT = "15 seconds";
const MAX_RECENT_MESSAGES = 6;
const MAX_OLDER_MESSAGE_CHARS = 600;
const MAX_LATEST_USER_CHARS = 1_200;
const MAX_LATEST_ASSISTANT_CHARS = 2_000;
const MAX_FILES_SUMMARY = 8;

const NATIVE_PROMPT_SUGGESTION_DRIVERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  const last = trimmed.charCodeAt(maxChars - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars;
  return `${trimmed.slice(0, end).trimEnd()}…`;
}

function isAutomatedUserMessage(message: OrchestrationV2ConversationMessage): boolean {
  return (
    message.idleCompaction !== undefined ||
    message.workflowScript === true ||
    message.scheduledTaskId !== undefined ||
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined
  );
}

function runDriverOf(
  settings: ServerSettingsContract,
  providerInstanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
): string {
  return (
    providers.find((provider) => provider.instanceId === providerInstanceId)?.driver ??
    settings.providerInstances[providerInstanceId]?.driver ??
    providerInstanceId
  );
}

/**
 * Formats the tail of a thread's conversation plus a brief summary of the latest run's
 * edited files and any failed command for next-prompt prediction.
 */
export function formatPromptSuggestionConversation(input: {
  readonly runId: RunId;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): string {
  const visible = input.messages.filter(
    (message) =>
      !message.streaming &&
      (message.role === "user" || message.role === "assistant") &&
      !isAutomatedUserMessage(message) &&
      message.text.trim().length > 0,
  );
  const recent = visible.slice(-MAX_RECENT_MESSAGES);
  const lines: string[] = [];
  for (let index = 0; index < recent.length; index++) {
    const message = recent[index]!;
    const isLatestRun = message.runId === input.runId;
    const budget = isLatestRun
      ? message.role === "assistant"
        ? MAX_LATEST_ASSISTANT_CHARS
        : MAX_LATEST_USER_CHARS
      : MAX_OLDER_MESSAGE_CHARS;
    const speaker = message.role === "user" ? "User" : "Assistant";
    lines.push(`${speaker}: ${truncateText(message.text, budget)}`);
  }

  const changedFiles = new Set<string>();
  let lastFailedCommand: string | null = null;
  for (const item of input.turnItems) {
    if (item.runId !== input.runId) continue;
    if (item.type === "file_change") {
      if (item.changes && item.changes.length > 0) {
        for (const change of item.changes) {
          if (changedFiles.size >= MAX_FILES_SUMMARY) break;
          changedFiles.add(change.path);
        }
      } else if (changedFiles.size < MAX_FILES_SUMMARY) {
        changedFiles.add(item.fileName);
      }
    } else if (
      item.type === "command_execution" &&
      (item.status === "failed" ||
        item.outputIndicatesFailure === true ||
        (item.exitCode !== undefined && item.exitCode !== 0))
    ) {
      const command = item.input.trim();
      if (command.length > 0) lastFailedCommand = truncateText(command, 200);
    }
  }

  if (changedFiles.size > 0) {
    lines.push(`Edited files in last turn: ${[...changedFiles].join(", ")}`);
  }
  if (lastFailedCommand !== null) {
    lines.push(`Failed command in last turn: ${lastFailedCommand}`);
  }
  return lines.join("\n\n");
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= max) break;
    map.delete(oldest);
  }
}

export interface PromptSuggestionServiceShape {
  readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  readonly subscribe: (threadId: ThreadId) => Stream.Stream<OrchestrationV2PromptSuggestion>;
}

export class PromptSuggestionService extends Context.Service<
  PromptSuggestionService,
  PromptSuggestionServiceShape
>()("t3/orchestration-v2/PromptSuggestionService") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessionManager = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;

  const generatedStore = yield* SubscriptionRef.make<
    ReadonlyMap<ThreadId, NonNullable<OrchestrationV2PromptSuggestion>>
  >(new Map());
  const inFlight = yield* FiberMap.make<ThreadId>();
  const requestedRunByThread = new Map<ThreadId, RunId>();

  const clearGenerated = (threadId: ThreadId) =>
    SubscriptionRef.update(generatedStore, (current) => {
      if (!current.has(threadId)) return current;
      const next = new Map(current);
      next.delete(threadId);
      return next;
    });

  const storeGenerated = (threadId: ThreadId, runId: RunId, text: string) =>
    SubscriptionRef.update(generatedStore, (current) => {
      const next = new Map(current);
      setBounded(next, threadId, { runId, text }, MAX_PROMPT_SUGGESTIONS);
      return next;
    });

  const generateForRun = Effect.fn("PromptSuggestionService.generateForRun")(
    function* (threadId: ThreadId, run: OrchestrationV2Run) {
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (
        settings === null ||
        !settings.promptSuggestionsEnabled ||
        settings.promptSuggestionsMode === "native"
      ) {
        return;
      }
      if (run.delegatedCompletion !== undefined || run.outputSchema !== undefined) {
        return;
      }

      const providers = yield* providerRegistry.getProviders.pipe(Effect.orElseSucceed(() => []));
      const driver = runDriverOf(settings, run.providerInstanceId, providers);
      if (
        settings.promptSuggestionsMode === "fallback" &&
        NATIVE_PROMPT_SUGGESTION_DRIVERS.has(driver)
      ) {
        return;
      }

      const records = yield* projections
        .getThreadRecords(threadId, ["runs", "messages", "turnItems"], {
          messageRoles: ["user", "assistant"],
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (records === null) return;

      const { thread, runs, messages, turnItems } = records;
      if (thread.deletedAt !== null || thread.archivedAt !== null || isDelegatedAppThread(thread)) {
        return;
      }
      const latestRun = runs.findLast(
        (candidate) => !(candidate.status === "cancelled" && candidate.startedAt === null),
      );
      if (latestRun?.id !== run.id || latestRun.status !== "completed") {
        return;
      }

      const userMessage = messages.find((message) => message.id === run.userMessageId);
      if (userMessage !== undefined && isAutomatedUserMessage(userMessage)) {
        return;
      }

      const conversation = formatPromptSuggestionConversation({
        runId: run.id,
        messages,
        turnItems,
      });
      if (conversation.length === 0) return;

      const modelSelection = resolvePromptSuggestionModelSelection(settings, providers);
      // Use an empty temp directory so CLI-backed providers never read the workspace checkout.
      const generated = yield* Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-prompt-suggestion-",
          });
          return yield* textGeneration.generatePromptSuggestion({
            cwd,
            conversation,
            projectId: thread.projectId,
            modelSelection,
          });
        }),
      ).pipe(
        Effect.timeoutOption(PROMPT_SUGGESTION_TIMEOUT),
        Effect.catchCause((cause) =>
          Effect.logDebug("orchestration-v2.model-prompt-suggestion-failed", {
            threadId,
            runId: run.id,
            cause,
          }).pipe(Effect.as(Option.none())),
        ),
      );
      if (Option.isNone(generated)) return;

      const text = generated.value.suggestion?.trim() ?? "";
      if (text.length === 0) return;
      if (
        userMessage !== undefined &&
        userMessage.attachments.length > 0 &&
        userMessage.text.trim().toLowerCase() === text.toLowerCase()
      ) {
        return;
      }

      const fresh = yield* projections
        .getThreadRecords(threadId, ["runs"])
        .pipe(Effect.orElseSucceed(() => null));
      const freshLatestRun = fresh?.runs.findLast(
        (candidate) => !(candidate.status === "cancelled" && candidate.startedAt === null),
      );
      if (fresh === null || fresh.thread.deletedAt !== null || freshLatestRun?.id !== run.id) {
        return;
      }

      yield* storeGenerated(threadId, run.id, text);
    },
    Effect.catchCause((cause) =>
      Effect.logDebug("orchestration-v2.prompt-suggestion-service-failed", { cause }),
    ),
  );

  // Runs on every domain event; spans belong on generateForRun, not every filtered event.
  const handle: PromptSuggestionServiceShape["handle"] = Effect.fnUntraced(function* (event) {
    if (event.type === "run.created") {
      yield* FiberMap.remove(inFlight, event.threadId);
      yield* clearGenerated(event.threadId);
      return;
    }
    if (event.type !== "run.updated") return;
    if (event.payload.status !== "completed") {
      if (event.payload.status === "cancelled" && event.payload.startedAt === null) {
        return;
      }
      yield* FiberMap.remove(inFlight, event.threadId);
      yield* clearGenerated(event.threadId);
      return;
    }
    if (requestedRunByThread.get(event.threadId) === event.payload.id) {
      return;
    }
    setBounded(requestedRunByThread, event.threadId, event.payload.id, MAX_PROMPT_SUGGESTIONS);
    yield* FiberMap.run(inFlight, event.threadId, generateForRun(event.threadId, event.payload));
  });

  const start: PromptSuggestionServiceShape["start"] = Effect.fn("PromptSuggestionService.start")(
    function* () {
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, handle).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("prompt suggestion event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  const subscribe: PromptSuggestionServiceShape["subscribe"] = (threadId) => {
    const generated = SubscriptionRef.changes(generatedStore).pipe(
      Stream.map((suggestions) => suggestions.get(threadId) ?? null),
      Stream.changes,
      Stream.mapEffect((suggestion) =>
        suggestion === null
          ? Effect.succeed(null)
          : projections.getThread(threadId).pipe(
              Effect.map((thread) => (thread.deletedAt === null ? suggestion : null)),
              Effect.orElseSucceed(() => null),
            ),
      ),
      Stream.changes,
    );
    return Stream.zipLatestWith(
      providerSessionManager.subscribePromptSuggestion(threadId),
      generated,
      (native, custom) => custom ?? native,
    ).pipe(Stream.changes);
  };

  return PromptSuggestionService.of({ start, handle, subscribe });
});

export const layer = Layer.effect(PromptSuggestionService, make);
