// Types of scripts/mcp-bench-lib.mjs for the TypeScript tests that import it.
export type BudgetVariants = { variants: Record<string, { tokens: number }> };
export declare const MCP_BUDGET: Readonly<{ claude: number; codex: number; acp: number }>;
export declare const DIVISOR: number;
export declare function estimateTokens(chars: number): number;
export declare function variantSize(
  tools: object[],
  instructions: string,
): { tools: number; toolsChars: number; instructionsChars: number; tokens: number };
export declare function baselineFor(variant: string, baseline: BudgetVariants): { tokens: number } | undefined;
export declare function checkBudget(
  baseline: BudgetVariants,
  dump: BudgetVariants,
): { variant: string; base: number; now: number; limit: number; ok: boolean }[];
export declare function quantile(sorted: number[], p: number): number;
