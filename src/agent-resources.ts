/**
 * The control-plane half of an agent handle: everything under `/v1/agents/{id}`.
 *
 * Split from `agent.ts` so the run surface stays readable, and assembled here from
 * `resources/*` so each capability group stays small enough to review. These paths
 * already carry the agent id in the URL and the API scopes them by it, so a handle
 * built from the wrong id cannot reach another agent's data.
 */

import { AGENTS_PATH } from "./constants";
import { hiroFetch, type ClientConfig, type HiroRequestInit } from "./http";
import { createAgentSharedContext } from "./resources/shared-context";
import {
  createConnections,
  createConversations,
  createCustomers,
  createFeedback,
  createMemory,
  createRuns,
  createTriggers,
} from "./resources/activity";
import { createAgentTests } from "./resources/agent-tests";
import { segment, type Call } from "./resources/base";
import {
  createDraft,
  createEnvironment,
  createRisk,
  createDuplicate,
  createSkillPins,
  createKeys,
  createLessons,
  createMcp,
  createModel,
  createPrompts,
  createPublish,
  createSubagents,
  createVariables,
  createVersions,
  createSpec,
} from "./resources/control";
import { createKnowledge } from "./resources/knowledge";
import { createPlayground } from "./resources/playground";
import {
  createAnnotationQueues,
  createDatasets,
  createEvaluators,
  createPlans,
  createScenarios,
  createWorkflow,
} from "./resources/lab";
import { createTables } from "./resources/tables";

export {
  segment,
  type Call,
  type CloseThreadOptions,
  type LimitOptions,
  type MemoryKind,
  type MemoryOptions,
  type PageOptions,
  type QueryValue,
  type SearchOptions,
  type UsageOptions,
} from "./resources/base";
export type { PromptVariables, Version } from "./resources/control";
export type {
  AgentTestRunAllOptions,
  AgentTestRunOptions,
  AgentTests,
} from "./resources/agent-tests";

export function agentBasePath(agentId: string): string {
  return `${AGENTS_PATH}/${segment(agentId)}`;
}

export function createResources(agentId: string, config: ClientConfig) {
  const base = agentBasePath(agentId);
  const call: Call = <T>(path: string, init: HiroRequestInit = {}) =>
    hiroFetch<T>(path, init, config);

  return {
    knowledge: createKnowledge(call, base),
    tables: createTables(call, base),
    memory: createMemory(call, base),
    conversations: createConversations(call, base),
    connections: createConnections(call, base),
    triggers: createTriggers(call, base),
    runs: createRuns(call, base),
    sharedContext: createAgentSharedContext(call, base),
    feedback: createFeedback(call, base),
    customers: createCustomers(call, base),

    model: createModel(call, base),
    keys: createKeys(call, base),
    versions: createVersions(call, base),
    draft: createDraft(call, base),
    spec: createSpec(call, base),
    publish: createPublish(call, base),
    subagents: createSubagents(call, base),
    skillPins: createSkillPins(call, base),
    duplicate: createDuplicate(call, base),
    prompts: createPrompts(call, base),
    mcp: createMcp(call, base),
    environment: createEnvironment(call, base),
    risk: createRisk(call, base),
    lessons: createLessons(call, base),
    variables: createVariables(call, base),

    evaluators: createEvaluators(call, base),
    datasets: createDatasets(call, base),
    annotationQueues: createAnnotationQueues(call, base),
    scenarios: createScenarios(call, base),
    plans: createPlans(call, base),
    workflow: createWorkflow(call, base),
    agentTests: createAgentTests(call, base),
    playground: createPlayground(call, base),
  };
}

export type AgentResources = ReturnType<typeof createResources>;
