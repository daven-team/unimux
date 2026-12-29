import type { ProviderId } from '../../../shared/providers';
import { ICONS } from '../ui/icons/registry';
import { CLAUDE_MARK, CODEX_MARK, PROVIDER_MARKS } from './providerMarks';
import type { BuiltinProviderId } from '../../../shared/providers.gen';
import { markVar, providerVar } from '../theme/tokens';

/** Every built-in provider that has a mark of its own (test/providers-page.test.ts keeps it equal to the registry). */
export const PROVIDER_ICON_IDS: readonly BuiltinProviderId[] = ['claude', 'codex', ...(Object.keys(PROVIDER_MARKS) as (keyof typeof PROVIDER_MARKS)[])];

function hasMark(id: string): id is keyof typeof PROVIDER_MARKS {
  return Object.prototype.hasOwnProperty.call(PROVIDER_MARKS, id);
}

/**
 * One mark per built-in provider: Claude's orange spark, and the provider's own mark for the others: in the colour of the
 * text when the mark has none of its own (Codex, OpenCode, Cursor, Grok ...), else in its provider colour; custom (`custom-*`), endpoint (`endpoint-*`) and unknown ids get the generic agent mark in the
 * custom provider colour. Decoration only (`aria-hidden`); one component for every view.
 */
export function ProviderIcon({ provider, size = 16 }: { provider: ProviderId; size?: number }) {
  const svg = (id: string, viewBox: number) => ({
    'data-testid': 'provider-icon',
    'data-provider-icon': id,
    className: 'provider-icon',
    width: size,
    height: size,
    viewBox: `0 0 ${viewBox} ${viewBox}`,
    'aria-hidden': true as const,
    focusable: 'false' as const,
  });
  if (provider === 'claude') {
    return (
      <svg {...svg('claude', 24)}>
        <path d={CLAUDE_MARK.d} fill={CLAUDE_MARK.fill} />
      </svg>
    );
  }
  if (provider === 'codex') {
    return (
      <svg {...svg('codex', 24)} style={{ fill: markVar('codex') }}>
        <path d={CODEX_MARK.d} fillRule="evenodd" clipRule="evenodd" />
      </svg>
    );
  }
  if (hasMark(provider)) {
    return (
      <svg {...svg(provider, 24)} fillRule="evenodd" style={{ fill: markVar(provider) }}>
        {PROVIDER_MARKS[provider].map((d, i) => <path key={i} d={d} clipRule="evenodd" />)}
      </svg>
    );
  }
  return (
    <svg {...svg('generic', 16)} fill="none" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" style={{ stroke: providerVar('custom') }}>
      {ICONS.agent.d.map((d, i) => <path key={i} d={d} vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}
