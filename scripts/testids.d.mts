// Types of scripts/testids.mjs for the TypeScript tests that import it.
export declare const tid: (id: string) => string;
export declare const tidStart: (prefix: string) => string;
export declare const SELECTOR_SINKS: readonly string[];
export declare const THIRD_PARTY_CLASS: RegExp;
export declare function classSelectorsIn(source: string): string[];
export declare function testIdsIn(source: string): { exact: string[]; prefixes: string[] };
export declare function renderedTestIds(files: string[]): { exact: Set<string>; prefixes: Set<string> };
export declare function scriptFiles(): string[];
