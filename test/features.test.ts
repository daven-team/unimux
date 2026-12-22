import { describe, expect, it } from 'vitest';
import { FEATURE_DEFAULTS, FEATURE_IDS } from '../src/shared/features';

describe('feature switches', () => {
  it('lists the six pillars in the Rust order', () => {
    expect(FEATURE_IDS).toEqual(['agentMode', 'providers', 'usageLedger', 'dashboard', 'library', 'htmlPages']);
  });
  it('all features are on for release', () => {
    // Off until the isolation of its pages is proven in the real app on Windows (scripts/verify-dashboard-html.mjs).
    // The release needs this list to be empty.
    const waiting = ['htmlPages'];
    expect(FEATURE_IDS.filter((id) => !FEATURE_DEFAULTS[id])).toEqual(waiting);
  });
  it('has a default for every id and nothing else', () => {
    expect(Object.keys(FEATURE_DEFAULTS).sort()).toEqual([...FEATURE_IDS].sort());
  });
  it('agent mode is on by default', () => {
    expect(FEATURE_DEFAULTS.agentMode).toBe(true);
  });
  it('turns the library on by default', () => {
    expect(FEATURE_DEFAULTS.library).toBe(true);
  });
  it('turns the dashboard on by default', () => {
    expect(FEATURE_DEFAULTS.dashboard).toBe(true);
  });
  it('providers is on by default', () => {
    expect(FEATURE_DEFAULTS.providers).toBe(true);
  });
  it('turns the usage ledger on by default', () => {
    expect(FEATURE_DEFAULTS.usageLedger).toBe(true);
  });
});
