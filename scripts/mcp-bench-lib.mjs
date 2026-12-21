// The pure core of scripts/mcp-bench.mjs and of the MCP token budget test (test/mcp-budget.test.ts): the token estimate, the
// size of what the model sees (the same formula as `variant_size` in src-tauri/crates/unimux-mcp/src/bench.rs) and the budget
// check of a catalog dump against the frozen 1.2.8 baseline (test/fixtures/mcp-budget-1.2.8.json).

/** How much a catalog variant may grow over 1.2.8, per client. */
export const MCP_BUDGET = Object.freeze({ claude: 0.15, codex: 0.10, acp: 0.10 });

/** Characters per token of the estimate. */
export const DIVISOR = 3.6;

/**
 * @param {number} chars
 * @returns {number}
 */
export function estimateTokens(chars) {
  return Math.round(chars / DIVISOR);
}

/**
 * The size of the tools as the model sees them (`[{name, description, input_schema}]`, annotations are not part of it) and
 * of the instructions as a JSON string, in UTF-16 units.
 * @param {object[]} tools
 * @param {string} instructions
 * @returns {{ tools: number; toolsChars: number; instructionsChars: number; tokens: number }}
 */
export function variantSize(tools, instructions) {
  const modelFacing = tools.map((/** @type {any} */ t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const toolsChars = JSON.stringify(modelFacing).length;
  const instructionsChars = JSON.stringify(instructions ?? '').length;
  return { tools: tools.length, toolsChars, instructionsChars, tokens: estimateTokens(toolsChars + instructionsChars) };
}

/**
 * The 1.2.8 row a variant is compared with: its own, else the `member` of the same client (a variant 1.2.8 did not have,
 * for example an Agent-mode session).
 * @param {string} variant `<client>/<role>`
 * @param {{ variants: Record<string, { tokens: number }> }} baseline
 * @returns {{ tokens: number } | undefined}
 */
export function baselineFor(variant, baseline) {
  const own = baseline.variants[variant];
  if (own) return own;
  const client = variant.split('/')[0];
  return baseline.variants[`${client}/member`];
}

/**
 * One row per dump variant; a variant without any baseline (or of an unknown client) is not ok.
 * @param {{ variants: Record<string, { tokens: number }> }} baseline
 * @param {{ variants: Record<string, { tokens: number }> }} dump
 * @returns {{ variant: string; base: number; now: number; limit: number; ok: boolean }[]}
 */
export function checkBudget(baseline, dump) {
  return Object.entries(dump.variants).map(([variant, size]) => {
    const client = variant.split('/')[0];
    const base = baselineFor(variant, baseline);
    const budget = /** @type {Record<string, number>} */ (MCP_BUDGET)[client];
    if (!base || budget === undefined) return { variant, base: base?.tokens ?? 0, now: size.tokens, limit: 0, ok: false };
    const limit = Math.floor(base.tokens * (1 + budget) + 1e-9);
    return { variant, base: base.tokens, now: size.tokens, limit, ok: size.tokens <= limit };
  });
}

/**
 * The value at quantile `p` of an ascending list.
 * @param {number[]} sorted
 * @param {number} p
 * @returns {number}
 */
export function quantile(sorted, p) {
  if (!sorted.length) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
