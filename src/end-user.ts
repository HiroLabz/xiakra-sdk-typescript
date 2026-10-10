/**
 * Who a call acts for: the `user` / `principal` pair every run and fork accepts.
 *
 * Split from `agent.ts` so a run and a conversation fork name the end user the same
 * way: `user` is the caller's own id for that person and becomes a `principal` of the
 * default kind, while an explicit `principal` wins when both are given.
 */

import { DEFAULT_PRINCIPAL_KIND } from "./constants";
import { IsolationError } from "./errors";
import type { Principal } from "./types";

/** The two ways a call names its end user. */
export type EndUserOptions = { user?: string; principal?: Principal };

const isolationMessage = (slug: string): string =>
  `Agent "${slug}" isolates data per end user. ` +
  `Pass { user: "<your end user id>" } to this call so it reads and writes only that user's data.`;

export function principalFor(options: EndUserOptions): Principal | undefined {
  if (options.principal !== undefined) return options.principal;
  const user = options.user?.trim();
  if (user === undefined || user === "") return undefined;
  return { kind: DEFAULT_PRINCIPAL_KIND, id: user };
}

/**
 * Belt and braces behind the type system: refuse an isolated call with no end user.
 *
 * The generated handle already makes this a compile error, but a hand-built
 * `createAgent` call, plain JavaScript, or an `any` at the call site all reach the
 * wire otherwise — and the failure there is silent data pooling, not an exception.
 */
export function assertEndUser(
  identity: { slug: string; isolated?: boolean },
  options: EndUserOptions
): void {
  if (identity.isolated !== true) return;
  const principal = principalFor(options);
  if (principal?.id !== undefined && principal.id !== null && principal.id.trim() !== "") return;
  throw new IsolationError(isolationMessage(identity.slug));
}
