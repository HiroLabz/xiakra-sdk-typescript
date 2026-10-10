/**
 * `client.connectors`: team and workspace credentials, shared by many agents.
 *
 * An agent's own connections and keys live on the agent handle (`agent.connections`).
 * Writes here need the `manage_agents` permission. Rotation keeps the credential's id,
 * and no call ever returns a secret.
 */

import type { JsonObject } from "../types";
import { patch, post, put, query, remove, segment, type Call } from "./base";
import { rotateBody, type RotateKeyOptions } from "./activity";

export const CONNECTORS_PATH = "/v1/connectors";

export type SharedScope = "team" | "workspace";
export type AuthorizeSharedOptions = { teamId?: string; connectionId?: string };
export type SetKeyOptions = {
  apiKey: string;
  apiSecret?: string;
  baseUrl?: string;
  expiresAt?: string;
};

function keyBody(options: SetKeyOptions): JsonObject {
  return {
    api_key: options.apiKey,
    ...(options.apiSecret === undefined ? {} : { api_secret: options.apiSecret }),
    ...(options.baseUrl === undefined ? {} : { base_url: options.baseUrl }),
    ...(options.expiresAt === undefined ? {} : { expires_at: options.expiresAt }),
  };
}

function createTeamKeys(call: Call, teamId: string) {
  const keys = `${CONNECTORS_PATH}/teams/${segment(teamId)}/keys`;
  return {
    list: <T = JsonObject[]>() => call<T>(keys),
    /** Share a credential with every agent of the team. */
    set: <T = JsonObject>(slug: string, credentials: SetKeyOptions) =>
      call<T>(`${keys}/${segment(slug)}`, put(keyBody(credentials))),
    rotate: <T = JsonObject>(slug: string, secret: RotateKeyOptions) =>
      call<T>(`${keys}/${segment(slug)}/rotate`, post(rotateBody(secret))),
    /** Set when the credential expires; `null` clears the date. */
    setExpiry: <T = JsonObject>(slug: string, expiresAt: string | null) =>
      call<T>(`${keys}/${segment(slug)}/expiry`, put({ expires_at: expiresAt })),
    /** Stop sharing the credential with the team. */
    delete: (slug: string) => call<void>(`${keys}/${segment(slug)}`, remove()),
  };
}

export function createConnectors(call: Call) {
  const shared = `${CONNECTORS_PATH}/shared`;
  const keys = `${CONNECTORS_PATH}/keys`;
  return {
    shared: {
      /** Connect an app for a team or the whole workspace with a supplied token. */
      create: <T = JsonObject>(spec: JsonObject) => call<T>(shared, post(spec)),
      /** Rename, re-key or set the expiry of a shared connection. */
      update: <T = JsonObject>(connectionId: string, changes: JsonObject) =>
        call<T>(`${shared}/${segment(connectionId)}`, patch(changes)),
      /** Start the OAuth handshake for a shared connection, or reconnect one. */
      authorize: <T = { authorize_url: string; connection_id: string }>(
        provider: string,
        scope: SharedScope,
        options: AuthorizeSharedOptions = {}
      ) =>
        call<T>(
          `${shared}/${segment(provider)}/authorize${query({
            scope,
            team_id: options.teamId,
            connection_id: options.connectionId,
          })}`,
          post()
        ),
      delete: (connectionId: string) => call<void>(`${shared}/${segment(connectionId)}`, remove()),
    },
    keys: {
      /** Every stored credential at any scope, with its expiry and never its secret. */
      all: <T = JsonObject[]>() => call<T>(`${keys}/all`),
      /** Replace the workspace credential's secret; its id stays the same. */
      rotate: <T = JsonObject>(slug: string, secret: RotateKeyOptions) =>
        call<T>(`${keys}/${segment(slug)}/rotate`, post(rotateBody(secret))),
      /** Set when the workspace credential expires; `null` clears the date. */
      setExpiry: <T = JsonObject>(slug: string, expiresAt: string | null) =>
        call<T>(`${keys}/${segment(slug)}/expiry`, put({ expires_at: expiresAt })),
      /** The credentials shared with one team. */
      team: (teamId: string) => createTeamKeys(call, teamId),
    },
  };
}
