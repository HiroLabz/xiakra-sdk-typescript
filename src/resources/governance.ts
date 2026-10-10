/**
 * Governance: action receipts, incidents and policy rules.
 *
 * Workspace-wide groups that sit above any one agent. Receipts are the audit trail of
 * what agents actually did, incidents are the workspace's record of something going
 * wrong plus its two emergency switches, and policy rules decide which tool calls run,
 * wait for a person, or are refused.
 */

import type { JsonObject } from "../types";
import { patch, post, put, query, remove, segment, type Call } from "./base";

const RECEIPTS_PATH = "/v1/receipts";
const INCIDENTS_PATH = "/v1/incidents";
const OPERATIONS_PATH = "/v1/operations";
const POLICY_PATH = "/v1/policy";

export type ReceiptFilters = {
  agentId?: string;
  tool?: string;
  outcome?: string;
  /** Maps to the API's `from` filter. */
  since?: string;
  /** Maps to the API's `to` filter. */
  until?: string;
};

export type ReceiptListOptions = ReceiptFilters & { limit?: number; offset?: number };

const receiptFilters = (filters: ReceiptFilters) => ({
  agent_id: filters.agentId,
  tool: filters.tool,
  outcome: filters.outcome,
  from: filters.since,
  to: filters.until,
});

/** What agents did, one receipt per tool action, across the whole workspace. */
export function createReceipts(call: Call) {
  return {
    list: <T = JsonObject>(options: ReceiptListOptions = {}) =>
      call<T>(
        `${RECEIPTS_PATH}${query({
          limit: options.limit,
          offset: options.offset,
          ...receiptFilters(options),
        })}`
      ),
    /** The matching receipts as CSV text (capped server-side), not parsed JSON. */
    export: <T = string>(filters: ReceiptFilters = {}) =>
      call<T>(`${RECEIPTS_PATH}/export${query(receiptFilters(filters))}`),
  };
}

export type IncidentSeverity = "low" | "medium" | "high";
export type IncidentStatus = "open" | "monitoring" | "resolved";

/** Incident records, their notes, and the workspace-wide pause and spend freeze. */
export function createIncidents(call: Call) {
  const one = (incidentId: string) => `${INCIDENTS_PATH}/${segment(incidentId)}`;
  return {
    list: <T = JsonObject[]>(filters: { status?: IncidentStatus } = {}) =>
      call<T>(`${INCIDENTS_PATH}${query({ status: filters.status })}`),
    /** One incident with its notes. */
    get: <T = JsonObject>(incidentId: string) => call<T>(one(incidentId)),
    create: <T = JsonObject>(title: string, severity?: IncidentSeverity) =>
      call<T>(INCIDENTS_PATH, post({ title, ...(severity === undefined ? {} : { severity }) })),
    update: <T = JsonObject>(
      incidentId: string,
      changes: { title?: string; severity?: IncidentSeverity; status?: IncidentStatus }
    ) => call<T>(one(incidentId), patch(changes)),
    delete: (incidentId: string) => call<void>(one(incidentId), remove()),
    addNote: <T = JsonObject>(incidentId: string, body: string) =>
      call<T>(`${one(incidentId)}/notes`, post({ body })),
    /** Whether agents are paused and spend is frozen workspace-wide, and why. */
    controls: <T = JsonObject>() => call<T>(`${INCIDENTS_PATH}/controls`),
    /** Flip `agents_paused` or `spend_frozen`, each with an optional `*_reason`. */
    setControls: <T = JsonObject>(changes: JsonObject) =>
      call<T>(`${INCIDENTS_PATH}/controls`, put(changes)),
  };
}

/** Turn a tool, or every tool matching a pattern like `slack_*`, off for the workspace. */
export type ToolSwitchSpec = { toolPattern: string; label?: string; reason?: string };

/** The operations view, the stop-running-jobs control and workspace tool switches. */
export function createOperations(call: Call) {
  const switches = `${OPERATIONS_PATH}/tool-switches`;
  return {
    /** Queued, stuck and failed jobs and unhealthy dependencies, for the key's mode. */
    overview: <T = JsonObject>() => call<T>(OPERATIONS_PATH),
    /** Cancel every executing plan and every running or paused workflow run. */
    stopJobs: <T = JsonObject>() => call<T>(`${OPERATIONS_PATH}/stop-jobs`, post()),
    toolSwitches: {
      /** The tools and integrations turned off for the whole workspace. */
      list: <T = JsonObject[]>() => call<T>(switches),
      /** Needs the manage-workspace permission. */
      turnOff: <T = JsonObject>(spec: ToolSwitchSpec) =>
        call<T>(
          switches,
          post({
            tool_pattern: spec.toolPattern,
            ...(spec.label === undefined ? {} : { label: spec.label }),
            ...(spec.reason === undefined ? {} : { reason: spec.reason }),
          })
        ),
      /** Turn a tool back on, by the `rule_id` of its switch. */
      turnOn: (ruleId: string) => call<void>(`${switches}/${segment(ruleId)}`, remove()),
    },
  };
}

export type PolicyRuleFilters = {
  scope?: "workspace" | "team" | "agent";
  teamId?: string;
  agentId?: string;
};

/** Rules that allow, hold for approval, or deny an agent's tool calls. */
export function createPolicy(call: Call) {
  const rule = (ruleId: string) => `${POLICY_PATH}/rules/${segment(ruleId)}`;
  return {
    list: <T = JsonObject[]>(filters: PolicyRuleFilters = {}) =>
      call<T>(
        `${POLICY_PATH}/rules${query({
          scope: filters.scope,
          team_id: filters.teamId,
          agent_id: filters.agentId,
        })}`
      ),
    /** `name`, `outcome` and `scope` are required. */
    create: <T = JsonObject>(spec: JsonObject) => call<T>(`${POLICY_PATH}/rules`, post(spec)),
    update: <T = JsonObject>(ruleId: string, changes: JsonObject) =>
      call<T>(rule(ruleId), patch(changes)),
    delete: (ruleId: string) => call<void>(rule(ruleId), remove()),
    /** Every rule that applies to one agent, with where each came from. */
    agentRules: <T = JsonObject[]>(agentId: string) =>
      call<T>(`${POLICY_PATH}/agents/${segment(agentId)}/rules`),
    /** Replay recent actions against draft rules without changing anything. */
    dryRun: <T = JsonObject>(spec: JsonObject) => call<T>(`${POLICY_PATH}/dry-run`, post(spec)),
  };
}
