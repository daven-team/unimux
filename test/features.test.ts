import { describe, expect, it } from 'vitest';
import { FEATURE_DEFAULTS, FEATURE_IDS } from '../src/shared/features';

describe('feature switches', () => {
  it('lists the switches in the Rust order', () => {
    expect(FEATURE_IDS).toEqual(['agentMode', 'providers', 'usageLedger', 'dashboard', 'library', 'htmlPages', 'desk', 'computerControl', 'voice', 'screenPicture', 'agentBrowser']);
  });
  it('all features but those that are not ready are on for release', () => {
    expect(FEATURE_IDS.filter((id) => !FEATURE_DEFAULTS[id])).toEqual(['computerControl', 'agentBrowser']);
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
  // scripts/verify-dashboard-html.mjs is what allows it.
  it('shows HTML pages by default', () => {
    expect(FEATURE_DEFAULTS.htmlPages).toBe(true);
  });
});
