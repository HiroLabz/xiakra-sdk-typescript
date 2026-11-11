/** The OpenInference settings that keep content inside the process when capture is off. */

import { runtime } from "../state";

export type HideConfig = Record<string, boolean>;

export function traceConfig(): HideConfig {
  if (runtime.settings?.captureContent !== false) return {};
  return {
    hideInputs: true,
    hideOutputs: true,
    hideInputMessages: true,
    hideOutputMessages: true,
    hideInputImages: true,
    hideInputText: true,
    hideOutputText: true,
    hidePrompts: true,
    hideEmbeddingVectors: true,
  };
}
