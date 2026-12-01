import { assert, describe, it, vi } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PromptSuggestion,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ServerSettings as ServerSettingsContract,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as PromptSuggestionService from "./PromptSuggestionService.ts";

const NOW = DateTime.makeUnsafe("2026-12-01T12:00:00.000Z");
const THREAD_ID = ThreadId.make("thread:prompt-suggestion");
const PROJECT_ID = ProjectId.make("project:prompt-suggestion");
const GENERATOR_ID = ProviderInstanceId.make("opencode-go");
const DIRECT_MODEL = {
  instanceId: GENERATOR_ID,
  model: "gemini-2.5-flash",
};

function makeThread(overrides: Partial<OrchestrationV2AppThread> = {}): OrchestrationV2AppThread {
  return {
    id: THREAD_ID,
    projectId: PROJECT_ID,
    title: "Test thread",
    branch: null,
    worktreePath: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    snoozedUntil: null,
    pinnedAt: null,
    pinOrder: null,
    visitedAt: null,
    unread: false,
    historyOrigin: "native_v2",
    lineage: {
      kind: "root",
      rootThreadId: THREAD_ID,
      parentThreadId: null,
      parentRunId: null,
      parentNodeId: null,
      subagentId: null,
    },
    forkedFrom: null,
    activeRunId: null,
    latestRunId: null,
    latestProviderThreadId: null,
    modelSelection: {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "gemini-3-pro",
    },
    runtimeMode: "approval-required",
    interactionMode: "default",
    titleGeneration: { status: "idle", attemptCount: NonNegativeInt.make(0) },
    pullRequests: [],
    linkedIssues: [],
    tags: [],
    ...overrides,
  } as OrchestrationV2AppThread;
}

function makeRun(
  runId: RunId,
  providerInstanceId: ProviderInstanceId,
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id: runId,
    threadId: THREAD_ID,
    ordinal: PositiveInt.make(1),
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "model-a" },
    providerThreadId: ProviderThreadId.make("provider-thread:1"),
    userMessageId: MessageId.make("message:user:1"),
    rootNodeId: NodeId.make("node:1"),
    activeAttemptId: null,
    status: "completed",
    requestedAt: NOW,
    startedAt: NOW,
    workStartedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as OrchestrationV2Run;
}

function makeMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
  runId: RunId,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(id),
    threadId: THREAD_ID,
    runId,
    role,
    text,
    attachments: [],
    streaming: false,
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "client" : "provider",
    ...overrides,
  } as OrchestrationV2ConversationMessage;
}

function makeRunUpdatedEvent(run: OrchestrationV2Run): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:run-updated:${run.id}:${run.status}`),
    threadId: run.threadId,
    type: "run.updated",
    payload: run,
    occurredAt: NOW,
  } as OrchestrationV2DomainEvent;
}

function makeRunCreatedEvent(run: OrchestrationV2Run): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:run-created:${run.id}`),
    threadId: run.threadId,
    type: "run.created",
    payload: run,
    occurredAt: NOW,
  } as OrchestrationV2DomainEvent;
}

interface HarnessOptions {
  readonly settings: Partial<ServerSettingsContract>;
  readonly thread?: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly generatePromptSuggestion?: TextGeneration.TextGeneration["Service"]["generatePromptSuggestion"];
}

function makeHarness(options: HarnessOptions) {
  return Effect.gen(function* () {
    const settings: ServerSettingsContract = {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerators: {
        [GENERATOR_ID]: {
          kind: "openaiCompatible",
          label: "OpenCode Go",
          baseUrl: "https://opencode.ai/zen/v1",
          apiKey: "secret",
          enabled: true,
        },
      },
      promptSuggestionsEnabled: true,
      promptSuggestionsMode: "fallback",
      promptSuggestionModelSelection: DIRECT_MODEL,
      ...options.settings,
    };

    const thread = options.thread ?? makeThread();
    const runsRef = yield* Ref.make(options.runs);
    const nativeSuggestions = yield* SubscriptionRef.make<OrchestrationV2PromptSuggestion>(null);
    const generateMock = vi.fn(
      options.generatePromptSuggestion ??
        (() => Effect.succeed({ suggestion: "Run the unit tests next" })),
    );

    const layer = PromptSuggestionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.empty,
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThread: () => Effect.succeed(thread),
            getThreadRecords: () =>
              Ref.get(runsRef).pipe(
                Effect.map(
                  (runs) =>
                    ({
                      thread,
                      runs,
                      messages: options.messages,
                      turnItems: options.turnItems ?? [],
                    }) as never,
                ),
              ),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            subscribePromptSuggestion: () => SubscriptionRef.changes(nativeSuggestions),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed(settings),
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({
            getProviders: Effect.succeed([
              {
                instanceId: ProviderInstanceId.make("codex"),
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                installed: true,
              },
              {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                driver: ProviderDriverKind.make("claudeAgent"),
                enabled: true,
                installed: true,
              },
              {
                instanceId: ProviderInstanceId.make("antigravity"),
                driver: ProviderDriverKind.make("antigravity"),
                enabled: true,
                installed: true,
              },
            ] as never),
          }),
          Layer.mock(TextGeneration.TextGeneration)({
            generatePromptSuggestion: generateMock,
          }),
          FileSystem.layerNoop({
            makeTempDirectoryScoped: () => Effect.succeed("/tmp/t3-prompt-suggestion-test"),
          }),
        ),
      ),
    );

    return { layer, runsRef, nativeSuggestions, generateMock };
  });
}

describe("formatPromptSuggestionConversation", () => {
  it("formats recent turns, edited files, and failed commands while skipping automated messages", () => {
    const runId = RunId.make("run:2");
    const text = formatPromptSuggestionConversation({
      runId,
      messages: [
        makeMessage("m0", "user", "/compact", RunId.make("run:0"), {
          idleCompaction: "onReturn",
        }),
        makeMessage("m1", "user", "Fix the retry loop", runId),
        makeMessage("m2", "assistant", "Updated retry backoff in client.ts.", runId),
        makeMessage("m3", "assistant", "still streaming...", runId, { streaming: true }),
      ],
      turnItems: [
        {
          id: TurnItemId.make("item:1"),
          threadId: THREAD_ID,
          runId,
          nodeId: NodeId.make("node:1"),
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: NonNegativeInt.make(0),
          status: "completed",
          title: null,
          startedAt: NOW,
          completedAt: NOW,
          updatedAt: NOW,
          type: "file_change",
          fileName: "src/client.ts",
        } as OrchestrationV2TurnItem,
        {
          id: TurnItemId.make("item:2"),
          threadId: THREAD_ID,
          runId,
          nodeId: NodeId.make("node:1"),
          providerThreadId: ProviderThreadId.make("pt:1"),
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: NonNegativeInt.make(1),
          status: "failed",
          title: null,
          startedAt: NOW,
          completedAt: NOW,
          updatedAt: NOW,
          type: "command_execution",
          input: "vp test run src/client.test.ts",
          exitCode: 1,
        } as OrchestrationV2TurnItem,
      ],
    });

    assert.isFalse(text.includes("/compact"));
    assert.isFalse(text.includes("still streaming"));
    assert.isTrue(text.includes("User: Fix the retry loop"));
    assert.isTrue(text.includes("Assistant: Updated retry backoff in client.ts."));
    assert.isTrue(text.includes("Edited files in last turn: src/client.ts"));
    assert.isTrue(text.includes("Failed command in last turn: vp test run src/client.test.ts"));
  });
});

const { formatPromptSuggestionConversation } = PromptSuggestionService;

describe("PromptSuggestionService", () => {
  it.effect("generates suggestions for Antigravity in fallback mode using the selected model", () =>
    Effect.gen(function* () {
      const runId = RunId.make("run:antigravity:1");
      const run = makeRun(runId, ProviderInstanceId.make("antigravity"));
      const harness = yield* makeHarness({
        settings: {
          promptSuggestionsEnabled: true,
          promptSuggestionsMode: "fallback",
          promptSuggestionModelSelection: DIRECT_MODEL,
        },
        runs: [run],
        messages: [
          makeMessage("message:user:1", "user", "Add retry logic", runId),
          makeMessage("message:assistant:1", "assistant", "Done. Want me to add tests?", runId),
        ],
      });

      yield* Effect.gen(function* () {
        const service = yield* PromptSuggestionService.PromptSuggestionService;
        const received = yield* Queue.unbounded<OrchestrationV2PromptSuggestion>();
        yield* service.subscribe(THREAD_ID).pipe(
          Stream.runForEach((value) => Queue.offer(received, value)),
          Effect.forkScoped,
        );
        assert.isNull(yield* Queue.take(received));

        yield* service.handle(makeRunUpdatedEvent(run));
        assert.deepEqual(yield* Queue.take(received), {
          runId,
          text: "Run the unit tests next",
        });
        assert.equal(harness.generateMock.mock.calls.length, 1);
        assert.deepEqual(harness.generateMock.mock.calls[0]?.[0]?.modelSelection, DIRECT_MODEL);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "keeps native suggestions for Codex in fallback mode without calling TextGeneration",
    () =>
      Effect.gen(function* () {
        const runId = RunId.make("run:codex:1");
        const run = makeRun(runId, ProviderInstanceId.make("codex"));
        const harness = yield* makeHarness({
          settings: {
            promptSuggestionsEnabled: true,
            promptSuggestionsMode: "fallback",
            promptSuggestionModelSelection: DIRECT_MODEL,
          },
          runs: [run],
          messages: [
            makeMessage("message:user:1", "user", "Refactor parser", runId),
            makeMessage("message:assistant:1", "assistant", "Refactored parser.", runId),
          ],
        });

        yield* Effect.gen(function* () {
          const service = yield* PromptSuggestionService.PromptSuggestionService;
          const received = yield* Queue.unbounded<OrchestrationV2PromptSuggestion>();
          yield* service.subscribe(THREAD_ID).pipe(
            Stream.runForEach((value) => Queue.offer(received, value)),
            Effect.forkScoped,
          );
          assert.isNull(yield* Queue.take(received));

          yield* service.handle(makeRunUpdatedEvent(run));
          yield* SubscriptionRef.set(harness.nativeSuggestions, {
            runId,
            text: "Native Codex suggestion",
          });
          assert.deepEqual(yield* Queue.take(received), {
            runId,
            text: "Native Codex suggestion",
          });
          assert.equal(harness.generateMock.mock.calls.length, 0);
        }).pipe(Effect.scoped, Effect.provide(harness.layer));
      }),
  );

  it.effect("generates suggestions for Claude in always mode", () =>
    Effect.gen(function* () {
      const runId = RunId.make("run:claude:1");
      const run = makeRun(runId, ProviderInstanceId.make("claudeAgent"));
      const harness = yield* makeHarness({
        settings: {
          promptSuggestionsEnabled: true,
          promptSuggestionsMode: "always",
          promptSuggestionModelSelection: DIRECT_MODEL,
        },
        runs: [run],
        messages: [
          makeMessage("message:user:1", "user", "Explain the cache bug", runId),
          makeMessage("message:assistant:1", "assistant", "Found the stale key.", runId),
        ],
      });

      yield* Effect.gen(function* () {
        const service = yield* PromptSuggestionService.PromptSuggestionService;
        const received = yield* Queue.unbounded<OrchestrationV2PromptSuggestion>();
        yield* service.subscribe(THREAD_ID).pipe(
          Stream.runForEach((value) => Queue.offer(received, value)),
          Effect.forkScoped,
        );
        assert.isNull(yield* Queue.take(received));

        yield* service.handle(makeRunUpdatedEvent(run));
        assert.deepEqual(yield* Queue.take(received), {
          runId,
          text: "Run the unit tests next",
        });
        assert.equal(harness.generateMock.mock.calls.length, 1);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    }),
  );

  it.effect("cancels in-flight generation and clears stored suggestion when a new run starts", () =>
    Effect.gen(function* () {
      const run1 = makeRun(RunId.make("run:1"), ProviderInstanceId.make("antigravity"));
      const run2 = makeRun(RunId.make("run:2"), ProviderInstanceId.make("antigravity"), {
        ordinal: PositiveInt.make(2),
        status: "running",
      });
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        settings: {
          promptSuggestionsEnabled: true,
          promptSuggestionsMode: "always",
          promptSuggestionModelSelection: DIRECT_MODEL,
        },
        runs: [run1],
        messages: [
          makeMessage("message:user:1", "user", "Check build", run1.id),
          makeMessage("message:assistant:1", "assistant", "Build succeeded.", run1.id),
        ],
        generatePromptSuggestion: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
      });

      yield* Effect.gen(function* () {
        const service = yield* PromptSuggestionService.PromptSuggestionService;
        yield* service.handle(makeRunUpdatedEvent(run1));
        yield* Deferred.await(started);

        yield* Ref.set(harness.runsRef, [run1, run2]);
        yield* service.handle(makeRunCreatedEvent(run2));
        yield* Deferred.await(interrupted);
      }).pipe(Effect.scoped, Effect.provide(harness.layer));
    }),
  );
});
