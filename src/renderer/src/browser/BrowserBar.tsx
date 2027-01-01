// Under the page: who has it, what the agent does there, and the way to take it, to give it back and to stop. Nobody has it: no bar.
import { useEffect, useState } from 'react';
import { browserAllowed, type BrowserReason, type BrowserView } from '../../../shared/browser';
import { siteOf } from '../../../shared/browserAddress';
import { browserLabel } from '../../../shared/browserSteps';
import type { MessageKey } from '../../../shared/i18n';
import { AgentAvatar } from '../agent/AgentAvatar';
import { useAgent } from '../agent/useAgent';
import { useThread } from '../agent/threadIndex';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { Clip } from '../ui/Clip';
import { cx } from '../ui/cx';
import { Icon } from '../ui/Icon';
import { useStore } from '../store';
import { useBrowsers } from './browserStore';

const ASKS: Readonly<Record<BrowserReason, MessageKey>> = {
  signIn: '{name} prosi: zaloguj się na {site}', code: '{name} prosi: wpisz kod na {site}', payment: '{name} prosi: dokończ płatność na {site}',
  captcha: '{name} prosi: potwierdź na {site}, że jesteś człowiekiem', other: '{name} prosi: zrób ten krok na {site}',
};
const FLASH_MS = 900;

/** Something the user pressed runs; what does not answer is free again in the end. */
function useBusy(): [boolean, (work: Promise<unknown>) => void] {
  const [isBusy, setBusy] = useState(false);
  return [isBusy, (work) => { setBusy(true); void work.catch(() => undefined).finally(() => setBusy(false)); }];
}

export function BrowserBar({ view }: { view: BrowserView }) {
  const { tr } = useI18n();
  const { threadId, step, asked = 'other' } = view;
  // No agent waits for a page that the setting left to the user.
  const isAllowed = useStore((st) => browserAllowed(st.s.settings));
  const [holder, isStopped] = isAllowed ? [view.holder, view.isStopped] : ['nobody' as const, false];
  const thread = useThread(threadId);
  const agent = useAgent(thread?.agentRef ?? '', thread?.provider);
  const flash = useBrowsers((st) => st.flashes[threadId] ?? 0);
  const [isFlashing, setFlashing] = useState(false);
  const [isBusy, run] = useBusy();
  useEffect(() => {
    if (flash === 0) return;
    setFlashing(true);
    const timer = window.setTimeout(() => setFlashing(false), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const site = visibleText(siteOf(view.tabs.find((tab) => tab.id === view.current)?.url ?? '') || step?.site || '');
  const name = agent.name;
  const words = holder === 'agent' ? tr('{name} steruje przeglądarką', { name })
    : holder === 'asked' ? tr(ASKS[asked], { name, site })
      : holder === 'user' ? tr('Masz przeglądarkę. Agent czeka.')
        : isStopped ? tr('Zatrzymano. Napisz do agenta, aby pozwolić mu działać dalej.') : '';
  // While the page is the user's.
  const note = view.typed === 'refused' ? tr('Strona chciała coś wysłać bez Twojego kliknięcia. Nie wysłano.')
    : view.typed ? tr('Na stronie jest tekst wpisany przez agenta.') : '';
  const said = [words, note].filter(Boolean).join(' ');
  const label = holder === 'agent' && step ? browserLabel(step) : null;
  const did = label && visibleText('text' in label ? label.text : tr(label.key, label.params));
  // The line is there before it says something: only then a screen reader hears it.
  return (
    <div className={cx('browser-bar', !said && 'is-empty', holder === 'asked' && 'is-asking')} data-testid="browser-bar" data-holder={holder}>
      {said && (holder === 'nobody' ? <Icon name="info" size={16} /> : <AgentAvatar agent={agent} size="sm" mood={holder === 'agent' ? 'working' : undefined} />)}
      <span className="browser-bar__words">
        <span role="status">{holder === 'asked' ? '' : said}</span>
        <span role="alert">{holder === 'asked' ? words : ''}</span>
        {did && <Clip className="browser-bar__step">{did}</Clip>}
      </span>
      {(holder === 'agent' || holder === 'asked') && (
        <span className={cx('browser-bar__take', isFlashing && 'is-flash')}>
          <Button size="sm" variant={holder === 'asked' ? 'primary' : 'secondary'} loading={isBusy} testId="browser-take" onClick={() => run(window.mc.browser.take(threadId))}>{tr('Przejmij')}</Button>
        </span>
      )}
      {holder === 'user' && <Button size="sm" variant="primary" loading={isBusy} testId="browser-give-back" onClick={() => run(window.mc.browser.giveBack(threadId))}>{tr('Oddaj agentowi')}</Button>}
      {holder !== 'nobody' && <Button size="sm" variant="ghost" testId="browser-stop" onClick={() => void window.mc.browser.stop(threadId).catch(() => undefined)}>{tr('Zatrzymaj')}</Button>}
    </div>
  );
}
