// The one-time card that introduces Agent mode, under the title bar's mode switch (1.3.0, plan 03 SH-1). It shows while
// Agent mode is switched on, the window is in CLI mode and the user has not closed it yet; every way of closing it
// (the buttons, Esc, a press outside) writes `settings.agentModeIntroDismissed: true`. It never moves the focus, so a
// terminal keeps the keyboard, Esc included (it interrupts Claude).
import { useI18n } from '../i18n';
import { useFeature } from '../features';
import { setUi, useStore } from '../store';
import { Button } from '../ui/Button';
import { Callout } from '../ui/Callout';
import { Popover } from '../ui/Popover';
import { chooseAppMode, dismissAgentModeIntro, useAppMode } from './appModeActions';
import { useIsFirstStart } from './firstStart';
import './shell.css';

export function AgentModeIntro({ anchor }: { anchor: HTMLElement | null }) {
  const { tr } = useI18n();
  const on = useFeature('agentMode');
  const dismissed = useStore((st) => st.s.settings.agentModeIntroDismissed === true);
  const mode = useAppMode();
  // The first start asks for itself (firstStart.ts).
  const isFirstStart = useIsFirstStart();
  const open = on && !dismissed && !isFirstStart && mode === 'cli' && !!anchor;
  const tryIt = () => {
    chooseAppMode('agent');
    dismissAgentModeIntro();
  };
  return (
    <Popover open={open} anchor={anchor} placement="bottom-start" onClose={dismissAgentModeIntro} passive ariaLabel={tr('Nowość: tryb Agent')} className="shell-mode-intro" testId="mode-intro">
      <Callout
        tone="info"
        title={tr('Nowość: tryb Agent')}
        actions={(
          <>
            <Button variant="primary" size="sm" testId="mode-intro-try" onClick={tryIt}>{tr('Wypróbuj')}</Button>
            <Button variant="ghost" size="sm" testId="mode-intro-later" onClick={dismissAgentModeIntro}>{tr('Nie teraz')}</Button>
            {/* The window with the notes of every release lies over the card, which is still there afterwards. */}
            <Button variant="ghost" size="sm" testId="mode-intro-news" onClick={() => setUi({ modal: { kind: 'changelog' } })}>{tr('Co nowego')}</Button>
          </>
        )}
      >
        {tr('Rozmawiaj z agentami w czacie, bez terminala. Siatki działają dalej w trybie CLI.')}
      </Callout>
    </Popover>
  );
}
