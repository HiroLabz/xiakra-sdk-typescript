/**
 * Trace the OpenAI SDK through OpenInference. Needs `@arizeai/openinference-instrumentation-openai`.
 *
 * ESM modules cannot be patched from outside, so hand over the module you import:
 * `import * as OpenAI from "openai"; await instrumentOpenAI(OpenAI);`
 */

import { warn } from "../log";
import { runtime } from "../state";
import { traceConfig } from "./content";

type Instrumentation = { manuallyInstrument(module: unknown): void; enable(): void; disable(): void };

/** Resolves whether the module is now traced; never throws. */
export async function instrumentOpenAI(openai: unknown): Promise<boolean> {
  if (runtime.provider === undefined) return false;
  try {
    const { OpenAIInstrumentation } = await import("@arizeai/openinference-instrumentation-openai");
    const instrumentation = new OpenAIInstrumentation({
      tracerProvider: runtime.provider as never,
      traceConfig: traceConfig(),
    }) as unknown as Instrumentation;
    instrumentation.manuallyInstrument(openai);
    instrumentation.enable();
    runtime.teardown.push(() => instrumentation.disable());
    return true;
  } catch (error) {
    warn(`@hiro-ai/sdk/observe could not instrument OpenAI (${(error as Error).name}). Is @arizeai/openinference-instrumentation-openai installed?`);
    return false;
  }
}
