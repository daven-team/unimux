// Types of scripts/screens/usage-demo.mjs for the TypeScript tests that import it.
export declare function usageTranscripts(options: { cwd: string; now?: number }): { path: string; text: string }[];
export declare function prepareUsageDemo(ws: { home: string; project: string }): Promise<Record<string, string>>;
