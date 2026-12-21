// Types of scripts/restart-lib.mjs for the TypeScript tests that import it.
export declare const PLACEHOLDERS: readonly ['PROJECT_A', 'PROJECT_B', 'DATA'];
export declare function fillPlaceholders(text: string, values: Record<string, string>): string;
export declare function missingPaths(expected: unknown, actual: unknown, path?: string): string[];
