/** Warnings observe emits. They go to `console.warn` once per message so a hot path never floods a log. */

const seen = new Set<string>();

export function warn(message: string): void {
  if (seen.has(message)) return;
  seen.add(message);
  console.warn(message);
}

export function info(message: string): void {
  console.info(message);
}

export function resetWarnings(): void {
  seen.clear();
}
