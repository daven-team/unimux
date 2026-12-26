/**
 * What the system itself knows of unimux on this computer. It is asked every time and never kept in `desk.json` (`Behaviour` of
 * desk.ts): the start with the system stands in the registry or in a launch agent, where the Task Manager may turn it off.
 */
export interface ComputerNow {
  startWithSystem: boolean;
  /** Why the start with the system does not follow its switch. */
  startBlocked?: 'taskManager' | 'unavailable';
  /** The computer is kept awake only on mains power. */
  hasBattery: boolean;
  /** How this run draws; the setting counts from the next start. */
  graphicsAtStart: 'on' | 'off';
}

export interface ComputerApi {
  get(): Promise<ComputerNow>;
  /** Answers with what the system says afterwards. */
  setStartWithSystem(on: boolean): Promise<ComputerNow>;
  /** Starts unimux anew, for a setting that counts from the next start. */
  restart(): Promise<void>;
}
