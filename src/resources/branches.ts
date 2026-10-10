/**
 * Regenerate, edit and switch: the calls that move a conversation's active branch.
 *
 * Spread into both conversation namespaces, the agent's and the workspace's, so the same
 * four methods read the same way from either. The routes live under
 * `/v1/conversations/{id}` whichever namespace issues them.
 *
 * None of these runs the agent. A regenerate or an edit answers with the question to run
 * next, and the caller sends it through the normal `run` or `stream` with the returned
 * conversation id; `agent.regenerate` and `agent.edit` do both steps in one call.
 */

import { CONVERSATIONS_PATH } from "../constants";
import { principalFor, type EndUserOptions } from "../end-user";
import type { BranchResult, ConversationMessage, ForkResult, JsonObject } from "../types";
import { page, post, segment, type Call, type PageOptions } from "./base";

/**
 * Who a fork or switch acts for, named exactly as a run names it.
 *
 * A browser or public key must name the end user, and so must any call acting for one.
 */
export type BranchOptions = EndUserOptions;

function forkBody(messageId: string, options: BranchOptions, fields: JsonObject = {}): JsonObject {
  const principal = principalFor(options);
  return { message_id: messageId, ...fields, ...(principal === undefined ? {} : { principal }) };
}

export function createConversationBranches(call: Call) {
  const one = (conversationId: string) => `${CONVERSATIONS_PATH}/${segment(conversationId)}`;
  return {
    /** The conversation's active branch, oldest first, each turn with its siblings. */
    messages: <T = ConversationMessage[]>(conversationId: string, options: PageOptions = {}) =>
      call<T>(`${one(conversationId)}/messages${page(options)}`),
    /**
     * Start a new answer to a question.
     *
     * `messageId` is the assistant reply to redo, or the user question it answered. Run
     * the result's `message` on its `conversation_id` and the new answer becomes a
     * sibling of the old reply.
     */
    regenerate: (conversationId: string, messageId: string, options: BranchOptions = {}) =>
      call<ForkResult>(`${one(conversationId)}/regenerate`, post(forkBody(messageId, options))),
    /**
     * Replace a user turn with `content`; the edited question becomes a sibling of the
     * original. Run the result's `message` to answer it.
     */
    edit: (
      conversationId: string,
      messageId: string,
      content: string,
      options: BranchOptions = {}
    ) =>
      call<ForkResult>(
        `${one(conversationId)}/edit`,
        post(forkBody(messageId, options, { content }))
      ),
    /**
     * Show another alternative: `messageId` is one of a turn's `sibling_ids`, and the
     * active branch continues from that sibling's newest descendant.
     */
    switch: (conversationId: string, messageId: string, options: BranchOptions = {}) =>
      call<BranchResult>(`${one(conversationId)}/branch`, post(forkBody(messageId, options))),
  };
}

export type ConversationBranches = ReturnType<typeof createConversationBranches>;
