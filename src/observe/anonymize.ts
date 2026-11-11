/** The anonymizer: named fields replaced everywhere, JSON text included, then a caller hook. */

import type { AnonymizerHook, AnonymizerRules } from "./config";

const REDACTED = "[redacted]";

function namesField(key: string, fields: ReadonlySet<string>): boolean {
  const lowered = key.toLowerCase();
  return fields.has(lowered) || fields.has(lowered.slice(lowered.lastIndexOf(".") + 1));
}

function scrubbed(value: unknown, fields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => scrubbed(item, fields));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        fields.has(key.toLowerCase()) ? REDACTED : scrubbed(item, fields),
      ])
    );
  }
  return value;
}

function scrubJsonText(value: string, fields: ReadonlySet<string>): string {
  if (fields.size === 0 || !/^\s*[{[]/.test(value)) return value;
  let decoded: unknown;
  try {
    decoded = JSON.parse(value);
  } catch {
    return value;
  }
  const next = JSON.stringify(scrubbed(decoded, fields));
  return next === JSON.stringify(decoded) ? value : next;
}

function hooked(hook: AnonymizerHook, key: string, value: unknown): unknown {
  try {
    return hook(key, value);
  } catch {
    return REDACTED;
  }
}

/** `attributes` with named fields replaced, inside JSON text too, then hooked. */
export function anonymizedAttributes(
  attributes: Record<string, unknown>,
  rules: AnonymizerRules
): Record<string, unknown> {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes)) {
    let current: unknown = value;
    if (namesField(key, rules.fields)) current = REDACTED;
    else if (typeof value === "string") current = scrubJsonText(value, rules.fields);
    if (rules.hook !== undefined) current = hooked(rules.hook, key, current);
    if (current !== undefined && current !== null) kept[key] = current;
  }
  return kept;
}
