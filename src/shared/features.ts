// Development feature switches of 1.3.0 (the Rust side is `unimux_core::features`). Each new area stays behind its switch
// until it is complete; its owner then flips the default to true here and in Rust in the same commit. Release builds read
// the defaults only; builds with the MC_* overrides take `MC_FEATURES` (`agentMode=on,dashboard=off`) on top of them.

export type FeatureId = 'agentMode' | 'providers' | 'usageLedger' | 'dashboard' | 'library' | 'htmlPages' | 'desk' | 'computerControl' | 'voice' | 'screenPicture' | 'agentBrowser';

/** Every switch, in the order of the Rust `FeatureId::ALL`. */
export const FEATURE_IDS: readonly FeatureId[] = ['agentMode', 'providers', 'usageLedger', 'dashboard', 'library', 'htmlPages', 'desk', 'computerControl', 'voice', 'screenPicture', 'agentBrowser'];

export type FeatureFlags = Record<FeatureId, boolean>;

/** The default of each switch (the Rust `DEFAULTS`, where `desk`, `computerControl`, `voice`, `screenPicture` and `agentBrowser` are on only in Windows; the app tells the page). */
export const FEATURE_DEFAULTS: FeatureFlags = {
  agentMode: true,
  providers: true,
  usageLedger: true,
  dashboard: true,
  library: true,
  htmlPages: true,
  desk: true,
  computerControl: true,
  voice: true,
  screenPicture: true,
  agentBrowser: true,
};
