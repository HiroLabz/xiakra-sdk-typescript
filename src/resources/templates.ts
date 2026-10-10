/**
 * `client.templates`: workspace templates for starting an agent or a workflow.
 *
 * A template is one agent spec document, saved by the workspace or shipped by Hiro.
 * Installing one creates a draft agent and returns its setup checklist, so nothing goes
 * live until someone connects what the checklist names. Applying a workflow template to
 * an existing agent lives on that agent (`agent.workflow.fromTemplate`).
 */

import type { JsonObject } from "../types";
import { post, query, remove, segment, type Call } from "./base";

export const TEMPLATES_PATH = "/v1/workspace-templates";

export type TemplateKind = "agent" | "workflow";
export type SaveTemplateOptions = { kind?: TemplateKind; description?: string };

export function createTemplates(call: Call) {
  const one = (id: string) => `${TEMPLATES_PATH}/${segment(id)}`;
  return {
    /** This workspace's templates first, then the ones Hiro ships. */
    list: <T = JsonObject[]>(kind?: TemplateKind) => call<T>(`${TEMPLATES_PATH}${query({ kind })}`),
    /** Save an agent, or the workflow on its canvas, as a template. Needs `manage_agents`. */
    save: <T = JsonObject>(agentId: string, name: string, options: SaveTemplateOptions = {}) =>
      call<T>(
        TEMPLATES_PATH,
        post({
          agent_id: agentId,
          name,
          ...(options.kind === undefined ? {} : { kind: options.kind }),
          ...(options.description === undefined ? {} : { description: options.description }),
        })
      ),
    /** Create a new draft agent from an agent template; `name` replaces the template's own. */
    install: <T = JsonObject>(templateId: string, name?: string) =>
      call<T>(`${one(templateId)}/install`, post(name === undefined ? {} : { name })),
    /** Delete one of this workspace's own templates. */
    delete: (templateId: string) => call<void>(one(templateId), remove()),
  };
}
