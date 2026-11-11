/**
 * Trace the Anthropic SDK through OpenInference. Needs `@arizeai/openinference-instrumentation-anthropic`.
 *
 * ESM modules cannot be patched from outside, so hand over the module you import:
 * `import * as Anthropic from "@anthropic-ai/sdk"; await instrumentAnthropic(Anthropic);`
 */

import { warn } from "../log";
import { runtime } from "../state";
import { traceConfig } from "./content";

type Instrumentation = { manuallyInstrument(module: unknown): void; enable(): void; disable(): void };

/** Resolves whether the module is now traced; never throws. */
export async function instrumentAnthropic(anthropic: unknown): Promise<boolean> {
  if (runtime.provider === undefined) return false;
  try {
    const { AnthropicInstrumentation } = await import("@arizeai/openinference-instrumentation-anthropic");
    const instrumentation = new AnthropicInstrumentation({
      tracerProvider: runtime.provider as never,
      traceConfig: traceConfig(),
    }) as unknown as Instrumentation;
    instrumentation.manuallyInstrument(anthropic);
    instrumentation.enable();
    runtime.teardown.push(() => instrumentation.disable());
    return true;
  } catch (error) {
    warn(`@hiro-ai/sdk/observe could not instrument Anthropic (${(error as Error).name}). Is @arizeai/openinference-instrumentation-anthropic installed?`);
    return false;
  }
}
