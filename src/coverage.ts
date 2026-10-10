/**
 * Machinery for measuring the facade rather than describing it.
 *
 * `walk` invokes every method the client exposes against a recording transport, so the
 * set of routes the SDK reaches is observed, not declared. Anything a caller can reach
 * by chaining properties and calling functions is reachable here too, which is what
 * makes the resulting manifest trustworthy enough for CI to gate on.
 */

import { fileURLToPath } from "node:url";

/**
 * Stands in for every path parameter, so a driven URL can be read back as a route.
 *
 * Shaped like a UUID because one of the parameters it stands in for is an agent id,
 * which `identityOf` refuses unless it parses as one. A sentinel that did not parse
 * would abort the walk at `agent()` and silently drop the entire run plane from the
 * recorded surface rather than failing loudly.
 */
export const SENTINEL = "00000000-0000-4000-8000-000000000000";
export const PARAM = "*";

/** How deep a chain of sub-resources may nest before the walk gives up. */
const MAX_DEPTH = 4;

/**
 * Properties the walk must not enter.
 *
 * `raw` takes an arbitrary path, so driving it would record the sentinel itself rather
 * than a route rather than a route the API serves; `config` and `identity` are plain data.
 */
const SKIP: ReadonlySet<string> = new Set(["raw", "config", "identity"]);

/**
 * Methods whose first argument is a shape, not an id.
 *
 * The multipart routes build a `FormData` from named fields, so a bare string
 * sentinel produces no file at all and the walk records nothing where the SDK does
 * in fact reach a route. Naming the few exceptions keeps those builders strict.
 */
const SHAPED_ARGS: ReadonlyMap<string, unknown> = new Map<string, unknown>([
  ["add", { file: SENTINEL }],
  ["extract", { file: SENTINEL, schema: SENTINEL }],
]);

export const COVERAGE_FILE = fileURLToPath(new URL("../coverage.json", import.meta.url));

/** A driven URL or an OpenAPI template, reduced to the route both describe. */
export function normalizePath(value: string): string {
  const withoutOrigin = value.replace(/^https?:\/\/[^/]+/, "");
  const withoutQuery = withoutOrigin.split("?")[0] ?? withoutOrigin;
  return withoutQuery
    .split("/")
    .map((part) => (part === SENTINEL || /^\{.+\}$/.test(part) ? PARAM : part))
    .join("/");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPromise(value: unknown): value is Promise<unknown> {
  return isPlainObject(value) && typeof (value as { then?: unknown }).then === "function";
}

/** `stream()` issues no request until it is pulled, so the walk pulls it once. */
function asAsyncIterator(value: unknown): AsyncIterator<unknown> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const factory = (value as Record<symbol, unknown>)[Symbol.asyncIterator];
  if (typeof factory !== "function") return undefined;
  return (factory as () => AsyncIterator<unknown>).call(value);
}

/**
 * Call one method with sentinel arguments and follow whatever it hands back.
 *
 * A method either performs a request (returning a promise the recording transport has
 * already seen) or returns a nested namespace, as `tables.rows(id)` does — so the
 * result is recursed into when it is neither.
 */
async function invoke(
  fn: (...args: unknown[]) => unknown,
  depth: number,
  name: string
): Promise<void> {
  const first = SHAPED_ARGS.get(name) ?? SENTINEL;
  const args = Array.from({ length: fn.length }, (_, index) => (index === 0 ? first : SENTINEL));
  let result: unknown;
  try {
    result = fn(...args);
  } catch {
    return;
  }
  if (isPromise(result)) {
    await result.catch(() => undefined);
    return;
  }
  const iterator = asAsyncIterator(result);
  if (iterator !== undefined) {
    await iterator.next().catch(() => undefined);
    return;
  }
  if (isPlainObject(result)) await walk(result, depth + 1);
}

/** Drive every reachable method on `node`, recording the routes each one requests. */
export async function walk(node: Record<string, unknown>, depth = 0): Promise<void> {
  if (depth > MAX_DEPTH) return;
  for (const [key, value] of Object.entries(node)) {
    if (SKIP.has(key)) continue;
    if (typeof value === "function") {
      await invoke(value as (...args: unknown[]) => unknown, depth, key);
      continue;
    }
    if (isPlainObject(value)) await walk(value, depth + 1);
  }
}
