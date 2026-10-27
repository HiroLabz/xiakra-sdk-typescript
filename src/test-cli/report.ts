/**
 * What `hiro test run` reports: console lines, JUnit XML and CTRF JSON.
 *
 * A test is one JUnit testcase and one CTRF test. `flaky` passes (it reached `must_pass`, as
 * the console's status rule says) and is marked flaky in CTRF; `fail` is a failure; `error`
 * (the run could not finish) is a JUnit error and a CTRF `other`.
 */

const PASSING = new Set(["pass", "flaky"]);
const SYMBOL: Record<string, string> = { pass: "PASS ", flaky: "FLAKY", fail: "FAIL ", error: "ERROR" };
const CTRF_STATUS: Record<string, string> = { pass: "passed", flaky: "passed", fail: "failed", error: "other" };
const TOOL_NAME = "hiro test";
const REPORT_FORMAT = "CTRF";
const SPEC_VERSION = "0.0.0";
const SUITE_NAME = "hiro agent tests";
const MS = 1000;
const XML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

type Check = { kind: string; status: string; reason: string };
type Trial = { n: number; status: string; error?: string | null; checks?: Check[] };

export type RunDetail = {
  id?: string;
  status?: string;
  passed?: number;
  total?: number;
  duration_ms?: number | null;
  error?: string | null;
  trials?: Trial[];
};

/** One test file's result: the finished run, or why it never ran. */
export type Outcome = { name: string; path: string; run?: RunDetail; problem?: string };

export function statusOf(outcome: Outcome): string {
  return outcome.run ? (outcome.run.status ?? "error") : "error";
}

export function passed(outcome: Outcome): boolean {
  return PASSING.has(statusOf(outcome));
}

function durationOf(outcome: Outcome): number {
  return outcome.run?.duration_ms ?? 0;
}

function trialLines(run: RunDetail): string[] {
  const lines: string[] = [];
  for (const trial of run.trials ?? []) {
    if (trial.status === "pass") continue;
    lines.push(`    run ${trial.n}: ${trial.status}`);
    if (trial.error) lines.push(`      ${trial.error}`);
    for (const check of trial.checks ?? []) {
      if (check.status === "fail") lines.push(`      x ${check.kind}: ${check.reason}`);
    }
  }
  return lines;
}

/** Each check that was not judged, once, so a pass never hides what went unchecked. */
function skippedLines(run: RunDetail): string[] {
  const seen = new Map<string, string>();
  for (const trial of run.trials ?? []) {
    for (const check of trial.checks ?? []) {
      if (check.status === "skip") seen.set(`${check.kind}\u0000${check.reason}`, `    - ${check.kind} not checked: ${check.reason}`);
    }
  }
  return [...seen.values()];
}

export function consoleLines(outcomes: Outcome[], runUrl?: string): string[] {
  const lines: string[] = [];
  for (const outcome of outcomes) {
    const run = outcome.run;
    const tally = run ? `${run.passed ?? 0}/${run.total ?? 0} runs passed` : "";
    lines.push(`${SYMBOL[statusOf(outcome)] ?? "ERROR"} ${outcome.name}  ${tally}`.trimEnd());
    const problem = outcome.problem ?? run?.error;
    if (problem) lines.push(`    ${problem}`);
    if (run) lines.push(...trialLines(run), ...skippedLines(run));
  }
  lines.push(`${outcomes.filter(passed).length} of ${outcomes.length} tests passed.`);
  if (runUrl) lines.push(`See every run in the console: ${runUrl}`);
  return lines;
}

function detail(outcome: Outcome): string {
  return [outcome.problem ?? "", ...trialLines(outcome.run ?? {})].join("\n").trim();
}

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

function seconds(ms: number): string {
  return (ms / MS).toFixed(3);
}

export function junitXml(outcomes: Outcome[]): string {
  const failures = outcomes.filter((o) => statusOf(o) === "fail").length;
  const errors = outcomes.filter((o) => statusOf(o) === "error").length;
  const total = outcomes.reduce((sum, o) => sum + durationOf(o), 0);
  const cases = outcomes.map((outcome) => {
    const head = `<testcase classname="${escapeXml(outcome.path)}" name="${escapeXml(outcome.name)}" time="${seconds(durationOf(outcome))}"`;
    const status = statusOf(outcome);
    const text = escapeXml(detail(outcome));
    if (status === "fail") return `${head}><failure message="The test failed.">${text}</failure></testcase>`;
    if (status === "error") {
      const message = escapeXml(outcome.problem ?? outcome.run?.error ?? "Run error.");
      return `${head}><error message="${message}">${text}</error></testcase>`;
    }
    if (status === "flaky") return `${head}><system-out>Flaky: ${text}</system-out></testcase>`;
    return `${head} />`;
  });
  const suite = `<testsuite name="${SUITE_NAME}" tests="${outcomes.length}" failures="${failures}" errors="${errors}" time="${seconds(total)}">`;
  return `<?xml version="1.0" encoding="utf-8"?>\n${suite}${cases.join("")}</testsuite>`;
}

export function ctrfJson(outcomes: Outcome[], startedMs: number, stoppedMs: number): string {
  const statuses = outcomes.map((o) => CTRF_STATUS[statusOf(o)] ?? "other");
  const count = (status: string) => statuses.filter((s) => s === status).length;
  const tests = outcomes.map((outcome, index) => ({
    name: outcome.name,
    status: statuses[index],
    duration: durationOf(outcome),
    filePath: outcome.path,
    flaky: statusOf(outcome) === "flaky",
    retries: Math.max(0, (outcome.run?.total ?? 1) - 1),
    message: detail(outcome) || null,
    extra: { run_id: outcome.run?.id ?? null },
  }));
  const summary = {
    tests: outcomes.length,
    passed: count("passed"),
    failed: count("failed"),
    pending: 0,
    skipped: 0,
    other: count("other"),
    start: startedMs,
    stop: stoppedMs,
  };
  const report = { reportFormat: REPORT_FORMAT, specVersion: SPEC_VERSION, results: { tool: { name: TOOL_NAME }, summary, tests } };
  return JSON.stringify(report, null, 2);
}
