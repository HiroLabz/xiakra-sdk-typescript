/**
 * The `hiro test` command line, parsed. The twin of the Python SDK's `hiro_ai.test_cli.args`:
 * same commands, flags and messages, so a team can switch SDKs without relearning the CLI.
 */

export const TEST = "test";
export const RUN = "run";
export const VALIDATE = "validate";
export const DRIVER_HIRO = "hiro";
export const DRIVER_OPENAI = "openai";
export const DRIVER_HTTP = "http";
export const DRIVER_COMMAND = "command";
export const DRIVERS = [DRIVER_HIRO, DRIVER_OPENAI, DRIVER_HTTP, DRIVER_COMMAND] as const;
export const DEFAULT_TIMEOUT_S = 900;
export const DEFAULT_TURN_TIMEOUT_S = 120;
export const DEFAULT_REPLY_FIELD = "reply";

export const USAGE = [
  "usage: hiro test run <file-or-dir>... [--agent ID] [--driver hiro|openai|http|command]",
  "         [--url URL] [--model NAME] [--header 'Name: value']... [--api-key-env NAME]",
  "         [--reply-field PATH] [--tool-calls-field PATH] [--command 'CMD']",
  "         [--tag TAG] [--junit FILE] [--ctrf FILE] [--timeout SECONDS] [--turn-timeout SECONDS]",
  "       hiro test validate <file-or-dir>... [--agent ID]",
  "  Test files end in .agenttest.yaml or .agenttest.yml. --agent falls back to HIRO_AGENT_ID.",
  "  --driver hiro (the default) runs a hosted agent on Hiro; openai, http and command drive",
  "  an agent that runs elsewhere from this machine, and Hiro judges its replies.",
].join("\n");

const VALUE_FLAGS = new Set([
  "--agent",
  "--driver",
  "--url",
  "--model",
  "--api-key-env",
  "--reply-field",
  "--tool-calls-field",
  "--command",
  "--tag",
  "--junit",
  "--ctrf",
  "--timeout",
  "--turn-timeout",
]);
const REPEATED_FLAGS = new Set(["--header"]);
const FLAGS_BY_COMMAND: Record<string, Set<string>> = {
  [RUN]: new Set([...VALUE_FLAGS, ...REPEATED_FLAGS]),
  [VALIDATE]: new Set(["--agent"]),
};
const NEEDS_URL = new Set<string>([DRIVER_OPENAI, DRIVER_HTTP]);

export type TestArgs = {
  command: string;
  paths: string[];
  options: Record<string, string>;
  headers: string[];
};

export function driverOf(args: TestArgs): string {
  return args.options["--driver"] ?? DRIVER_HIRO;
}

export function secondsOf(args: TestArgs, flag: string, fallback: number): number {
  const value = args.options[flag];
  return value === undefined ? fallback : Number(value);
}

function checkNumber(options: Record<string, string>, flag: string): void {
  const value = options[flag];
  if (value === undefined) return;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive number of seconds.\n${USAGE}`);
  }
}

function check(args: TestArgs): TestArgs {
  const driver = driverOf(args);
  if (!(DRIVERS as readonly string[]).includes(driver)) {
    throw new Error(`--driver must be one of ${DRIVERS.join(", ")}.\n${USAGE}`);
  }
  if (NEEDS_URL.has(driver) && !args.options["--url"]) {
    throw new Error(`--driver ${driver} needs --url.\n${USAGE}`);
  }
  if (driver === DRIVER_COMMAND && !args.options["--command"]) {
    throw new Error(`--driver command needs --command.\n${USAGE}`);
  }
  for (const header of args.headers) {
    const name = header.split(":", 1)[0]?.trim() ?? "";
    if (!header.includes(":") || name === "") {
      throw new Error(`--header must look like 'Name: value', not '${header}'.\n${USAGE}`);
    }
  }
  checkNumber(args.options, "--timeout");
  checkNumber(args.options, "--turn-timeout");
  return args;
}

/** Read `test <command> <paths> [flags]`; throws an `Error` naming what is wrong. */
export function parseArgs(argv: string[]): TestArgs {
  const command = argv[1] ?? "";
  const allowed = FLAGS_BY_COMMAND[command];
  if (argv[0] !== TEST || allowed === undefined) throw new Error(USAGE);
  const rest = argv.slice(2);
  const options: Record<string, string> = {};
  const headers: string[] = [];
  const paths: string[] = [];
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index] as string;
    if (!token.startsWith("--")) {
      paths.push(token);
      continue;
    }
    if (!allowed.has(token)) throw new Error(`hiro test ${command} does not take ${token}.\n${USAGE}`);
    const value = rest[index + 1];
    if (value === undefined) throw new Error(`${token} needs a value.\n${USAGE}`);
    if (REPEATED_FLAGS.has(token)) headers.push(value);
    else options[token] = value;
    index += 1;
  }
  if (paths.length === 0) {
    throw new Error(`hiro test ${command} needs at least one file or folder.\n${USAGE}`);
  }
  return check({ command, paths, options, headers });
}
