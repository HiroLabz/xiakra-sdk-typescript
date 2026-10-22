/**
 * Regenerate, edit and stop, as one call each on an agent handle.
 *
 * Split from `agent.ts` so the run surface stays readable. A regenerate or an edit is two
 * requests: the fork on `conversations` moves the conversation's active branch and hands
 * back the question to answer, then the ordinary `run` or `stream` answers it on that
 * conversation. Nothing here is a new way to run an agent, so every run option (`user`,
 * `schema`, `knowledge` and the rest) means exactly what it means on `run`.
 */

import type { AgentIdentity, IsolatedRunOptions, RunOptions } from "./agent";
import { agentStream, steerRun, stopStream, type AgentStream } from "./agent-stream";
import { assertEndUser, principalFor, type EndUserOptions } from "./end-user";
import type { ClientConfig } from "./http";
import type { ConversationBranches } from "./resources/branches";
import type { StreamEvent } from "./stream";
import type { ForkResult, JsonObject, RunResult, SteerResult, StopResult } from "./types";

/** What the controls drive: the handle's own run, stream and conversations. */
type ChatHost<Output> = {
  run(message: string, options?: RunOptions): Promise<RunResult<Output>>;
  stream(message: string, options?: RunOptions): AgentStream<Output>;
  conversations: ConversationBranches;
};

const onFork = (options: RunOptions, fork: ForkResult): RunOptions =>
  ({ ...options, conversation: fork.conversation_id }) as RunOptions;

export function createChatControls<Output = JsonObject>(
  identity: AgentIdentity,
  config: ClientConfig,
  host: ChatHost<Output>
) {
  async function* forked(
    fork: () => Promise<ForkResult>,
    options: RunOptions
  ): AsyncGenerator<StreamEvent<Output>> {
    const result = await fork();
    yield* host.stream(result.message, onFork(options, result));
  }

  const regenerateFork = (conversationId: string, messageId: string, options: RunOptions) => {
    assertEndUser(identity, options);
    return () => host.conversations.regenerate(conversationId, messageId, options);
  };

  const editFork = (
    conversationId: string,
    messageId: string,
    content: string,
    options: RunOptions
  ) => {
    assertEndUser(identity, options);
    return () => host.conversations.edit(conversationId, messageId, content, options);
  };

  return {
    /**
     * Answer a question again; the new reply becomes a sibling of the old one.
     *
     * `messageId` is the assistant reply to redo, or the user question it answered.
     */
    async regenerate(
      conversationId: string,
      messageId: string,
      options: RunOptions = {}
    ): Promise<RunResult<Output>> {
      const fork = await regenerateFork(conversationId, messageId, options)();
      return host.run(fork.message, onFork(options, fork));
    },

    /** Replace a user turn with `content` and answer the edited question. */
    async edit(
      conversationId: string,
      messageId: string,
      content: string,
      options: RunOptions = {}
    ): Promise<RunResult<Output>> {
      const fork = await editFork(conversationId, messageId, content, options)();
      return host.run(fork.message, onFork(options, fork));
    },

    /** `regenerate`, streamed; the fork is sent when the stream is first read. */
    regenerateStream(
      conversationId: string,
      messageId: string,
      options: RunOptions = {}
    ): AgentStream<Output> {
      const fork = regenerateFork(conversationId, messageId, options);
      return agentStream<Output>(forked(fork, options), config);
    },

    /** `edit`, streamed; the fork is sent when the stream is first read. */
    editStream(
      conversationId: string,
      messageId: string,
      content: string,
      options: RunOptions = {}
    ): AgentStream<Output> {
      const fork = editFork(conversationId, messageId, content, options);
      return agentStream<Output>(forked(fork, options), config);
    },

    /**
     * Stop a running stream by the `run_id` its `status` frame announced.
     *
     * For a stream held elsewhere. Holding the stream itself, `stream.stop()` does the
     * same without tracking the id.
     */
    stopStream: (runId: string): Promise<StopResult> => stopStream(runId, config),

    /**
     * Add a message to the conversation's running reply without stopping it; the reply
     * answers it before it ends. Rejects with 409 `no_run` when no reply can take it (send
     * it as a normal message instead), 409 `approval_pending` while a card waits, and 429
     * past five waiting messages.
     */
    async steer(conversationId: string, message: string, options: EndUserOptions = {}): Promise<SteerResult> {
      assertEndUser(identity, options);
      return steerRun(conversationId, message, principalFor(options), config);
    },
  };
}

export type ChatControls<Output = JsonObject> = ReturnType<typeof createChatControls<Output>>;

/** The same controls with the end user required, for an isolated agent's handle. */
export type IsolatedChatControls<Output = JsonObject> = Omit<
  ChatControls<Output>,
  "regenerate" | "edit" | "regenerateStream" | "editStream" | "steer"
> & {
  steer(conversationId: string, message: string, options: EndUserOptions & { user: string }): Promise<SteerResult>;
  regenerate(
    conversationId: string,
    messageId: string,
    options: IsolatedRunOptions
  ): Promise<RunResult<Output>>;
  edit(
    conversationId: string,
    messageId: string,
    content: string,
    options: IsolatedRunOptions
  ): Promise<RunResult<Output>>;
  regenerateStream(
    conversationId: string,
    messageId: string,
    options: IsolatedRunOptions
  ): AgentStream<Output>;
  editStream(
    conversationId: string,
    messageId: string,
    content: string,
    options: IsolatedRunOptions
  ): AgentStream<Output>;
};
