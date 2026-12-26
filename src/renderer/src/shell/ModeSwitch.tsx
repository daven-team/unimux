// The Agent / CLI mode switch of the title bar (1.3.0, plan 03 SH-1). Hidden while the `agentMode` feature is off; the
// first time it shows (in CLI mode) the intro card points at it.
import { useState, type MouseEvent } from 'react';
import type { AppMode } from '../../../shared/appMode';
import { useNeeds } from '../agent/needsFeed';
import { useI18n } from '../i18n';
import { useFeature } from '../features';
import { titleWithShortcut, useShortcutText } from '../shortcuts';
import { SegmentedControl } from '../ui/SegmentedControl';
import { chooseAppMode, useAppMode } from './appModeActions';
import { AgentModeIntro } from './AgentModeIntro';
import './shell.css';

export function ModeSwitch() {
  const on = useFeature('agentMode');
  if (!on) return null;
  return <ModeSwitchOn />;
}

function ModeSwitchOn() {
  const { tr } = useI18n();
  useShortcutText(); // the tooltip follows a rebound mode.toggle
  const mode = useAppMode();
  // Of the mode on the screen the tile of its panel has the number.
  const { counts } = useNeeds();
  const waits = { agent: mode === 'cli' && counts.chats + counts.runs > 0, cli: mode === 'agent' && counts.cells > 0 };
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null);
  // The control says nothing about a click on what is chosen already; over a page that click asks for the work of the mode.
  function onClick(e: MouseEvent): void {
    if ((e.target as Element).closest(`[data-testid="mode-switch-${mode}"]`)) chooseAppMode(mode);
  }
  return (
    <div ref={setAnchor} className="shell-mode-switch no-drag" onClick={onClick} title={titleWithShortcut(tr('Przełącz tryb Agent / CLI'), 'mode.toggle')}>
      <SegmentedControl<AppMode>
        testId="mode-switch"
        size="sm"
        ariaLabel={tr('Tryb pracy')}
        value={mode}
        options={[
          { value: 'agent', label: tr('Agent'), testId: 'mode-switch-agent', news: waits.agent ? tr('Ktoś czeka na Ciebie') : undefined },
          { value: 'cli', label: tr('CLI'), testId: 'mode-switch-cli', news: waits.cli ? tr('Ktoś czeka na Ciebie') : undefined },
        ]}
        onChange={chooseAppMode}
      />
      <AgentModeIntro anchor={anchor} />
    </div>
  );
}
