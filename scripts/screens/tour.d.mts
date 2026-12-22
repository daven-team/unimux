// Types of scripts/screens/tour.mjs for the TypeScript tests that import it.
export interface DemoPage {
  cdp(method: string, params?: object): Promise<any>;
  evaluate(expression: string): Promise<any>;
  until(expression: string | (() => unknown), label: string, ms?: number): Promise<any>;
  click(selector: string, text?: string, opts?: { partial?: boolean }): Promise<void>;
  key(key: string, modifiers?: number): Promise<void>;
  screenshot(file: string, opts?: { settle?: number }): Promise<void>;
  setScale(scale: number): Promise<void>;
}
export interface DemoApp extends DemoPage {
  quit(): Promise<void>;
}
export type ScreenDef = {
  name: string;
  mode: 'cli' | 'agent';
  feature?: string;
  /** Runs on a second app over an empty data dir (the first start). */
  fresh?: boolean;
  /** Seeds more data for the screen and gives the variables of its app; screens with the same function share one launch. */
  prepare?(ws: object): Promise<Record<string, string>>;
  /** Brings the screen up; may return another page of the app (a detached window) to capture instead of the main one. */
  open(app: DemoApp): Promise<void | DemoPage>;
  close?(app: DemoApp): Promise<void>;
};
export declare const SCREENS: ScreenDef[];
