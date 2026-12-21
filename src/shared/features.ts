// Development feature switches of 1.3.0 (the Rust side is `unimux_core::features`). Each new area stays behind its switch
// until it is complete; its owner then flips the default to true here and in Rust in the same commit. Release builds read
// the defaults only; builds with the MC_* overrides take `MC_FEATURES` (`agentMode=on,dashboard=off`) on top of them.

export type FeatureId = 'agentMode' | 'providers' | 'usageLedger' | 'dashboard' | 'library' | 'htmlPages';

/** Every switch, in the order of the Rust `FeatureId::ALL`. */
export const FEATURE_IDS: readonly FeatureId[] = ['agentMode', 'providers', 'usageLedger', 'dashboard', 'library', 'htmlPages'];

export type FeatureFlags = Record<FeatureId, boolean>;

/** The default of each switch (the Rust `DEFAULTS`). */
export const FEATURE_DEFAULTS: FeatureFlags = {
  agentMode: false,
  providers: false,
  usageLedger: false,
  dashboard: false,
  library: false,
  htmlPages: false,
};
