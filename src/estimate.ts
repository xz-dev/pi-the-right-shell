import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const CHARS_PER_TOKEN = 3.5;

/** Same ratio as `@earendil-works/pi-ai/utils/estimate`. Pi's extension loader rewrites that subpath. */
function fallbackEstimate(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function loadEstimate(): (text: string) => number {
  try {
    const require = createRequire(import.meta.url);
    const packageJson = require.resolve("@earendil-works/pi-ai/package.json");
    const loaded = require(join(dirname(packageJson), "dist/utils/estimate.js")) as {
      estimateTextTokens?: (text: string) => number;
    };
    return loaded.estimateTextTokens ?? fallbackEstimate;
  } catch {
    return fallbackEstimate;
  }
}

export const estimateTextTokens = loadEstimate();
