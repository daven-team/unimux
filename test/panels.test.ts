import { describe, expect, it } from 'vitest';
import { normalizePanelWidth, PANEL_LIMITS } from '../src/shared/panels';
import { defaultState, normalizeState } from '../src/shared/state';

describe('side panel widths', () => {
  it('loads older state with default widths and bounds invalid stored preferences', () => {
    const { sidebarWidth: _left, snippetsWidth: _right, ...old } = defaultState();
    expect(normalizeState(old)).toMatchObject({ sidebarWidth: 228, snippetsWidth: 280 });
    expect(normalizeState({ ...old, sidebarWidth: -10, snippetsWidth: 900 })).toMatchObject({ sidebarWidth: 200, snippetsWidth: 520 });
    expect(normalizePanelWidth(NaN, 'sidebar')).toBe(PANEL_LIMITS.sidebar.default);
    expect(normalizePanelWidth('300', 'snippets')).toBe(PANEL_LIMITS.snippets.default);
  });

});
