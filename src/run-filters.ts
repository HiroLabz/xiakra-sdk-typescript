/**
 * Run filters: the JSON conditions run search takes, and the compact `field~op~value` text.
 *
 * The grammar belongs to the API (`domain/log_filters.py`). A condition is
 * `{ field, op, value }` with `op` one of `is`, `is_not`, `contains`, `gt`, `lt`, `between`
 * (a two-item list) or `is_empty` (no value); the API checks each one and answers 422 for one
 * it does not know. This module only builds, spells and reads them. The text form is what the
 * console keeps in its address bar and what `hiro trace export --filter` takes.
 */

export type FilterCondition = { field: string; op: string; value?: unknown };
export type Filters = readonly FilterCondition[] | string;

const FIELD_SEPARATOR = "~";
const FILTER_SEPARATOR = ";";
const LIST_SEPARATOR = ",";
const IS_EMPTY = "is_empty";
const BETWEEN = "between";

/** One condition, for example `where("status", "is", "error")`. */
export function where(field: string, op: string, value?: unknown): FilterCondition {
  return op === IS_EMPTY ? { field, op } : { field, op, value };
}

function component(value: string): string {
  return encodeURIComponent(value).replace(/~/g, "%7E");
}

function spell(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return value === undefined || value === null ? "" : JSON.stringify(value);
}

/** The compact text form of `conditions`. */
export function encodeFilters(conditions: readonly FilterCondition[]): string {
  return conditions
    .map((item) => {
      const value = Array.isArray(item.value)
        ? item.value.map((part) => component(spell(part))).join(LIST_SEPARATOR)
        : component(spell(item.value));
      return [component(item.field), item.op, value].join(FIELD_SEPARATOR);
    })
    .join(FILTER_SEPARATOR);
}

/** The conditions a compact text names. Values stay text; the API types them. */
export function decodeFilters(text: string): FilterCondition[] {
  if (!text.trim()) return [];
  return text.split(FILTER_SEPARATOR).map((part) => {
    const pieces = part.split(FIELD_SEPARATOR);
    if (pieces.length < 3) throw new Error(`Malformed filter ${JSON.stringify(part)}. Write field~op~value.`);
    const field = decodeURIComponent(pieces[0] ?? "");
    const op = pieces[1] ?? "";
    const raw = pieces.slice(2).join(FIELD_SEPARATOR);
    if (op === IS_EMPTY) return where(field, op);
    if (op === BETWEEN) return where(field, op, raw.split(",").map(decodeURIComponent));
    return where(field, op, decodeURIComponent(raw));
  });
}

/** The JSON `filter` query value for conditions, or for text already in compact form. */
export function filterParam(filters: Filters | undefined): string | undefined {
  if (filters === undefined) return undefined;
  if (typeof filters === "string" && filters.trimStart().startsWith("[")) return filters;
  const conditions = typeof filters === "string" ? decodeFilters(filters) : filters;
  return conditions.length === 0 ? undefined : JSON.stringify(conditions);
}
