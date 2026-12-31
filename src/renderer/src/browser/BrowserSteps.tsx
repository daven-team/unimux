// "Co robił agent": the steps of the agents in the browser of one chat, from the log (unimux-browser log.rs), the newest first.
import { useEffect, useState } from 'react';
import type { LoggedBrowserStep } from '../../../shared/browser';
import { browserLabel } from '../../../shared/browserSteps';
import type { MessageKey } from '../../../shared/i18n';
import { visibleText } from '../dashboard/scriptText';
import { useI18n } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { EmptyState } from '../ui/EmptyState';
import { Skeleton } from '../ui/Skeleton';

/** What an agent is told when a step does not happen (unimux-browser error.rs), by its beginning, and what the user reads for it. */
const REASONS: readonly (readonly [string, MessageKey])[] = [
  ['The user refused', 'Nie było na to zgody.'],
  ['The user did not answer', 'Nikt nie odpowiedział na pytanie.'],
  ['The user stopped the browser', 'Przeglądarka była zatrzymana.'],
  ['The user still has the page', 'Strona była u Ciebie.'],
  ['The page does not answer', 'Strona nie odpowiadała.'],
  ['That element is not there any more', 'Tego miejsca nie było już na stronie.'],
  ['This is a field for a password', 'To pole wypełniasz tylko Ty.'],
  ['This address is not allowed', 'Tej strony nie można tu otworzyć'],
];

export function BrowserSteps({ threadId, onClose }: { threadId: string; onClose: () => void }) {
  const { tr, language } = useI18n();
  const [steps, setSteps] = useState<readonly LoggedBrowserStep[] | null>(null);
  useEffect(() => {
    let isHere = true;
    void window.mc.browser.steps(threadId).catch(() => []).then((found) => { if (isHere) setSteps([...found].reverse()); });
    return () => { isHere = false; };
  }, [threadId]);
  const today = new Date().toDateString();
  const timeOf = (at: number): string => {
    const time = new Date(at);
    return time.toDateString() === today
      ? time.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
      : time.toLocaleString(language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  };
  return (
    <Dialog open onClose={onClose} title={tr('Co robił agent')} size="lg" testId="browser-steps" initialFocus="dialog">
      {steps === null ? <Skeleton lines={4} /> : steps.length === 0 ? <EmptyState icon="globe" description={tr('Agent nic tu jeszcze nie robił.')} /> : (
        <ol className="browser-steps">
          {steps.map((step, i) => {
            const label = browserLabel(step);
            const words = 'text' in label ? label.text : tr(label.key, label.params);
            const reason = step.failure && REASONS.find(([start]) => step.failure!.startsWith(start))?.[1];
            return (
              <li key={i} className="browser-steps__one">
                <time className="browser-steps__time" dateTime={new Date(step.at).toISOString()}>{timeOf(step.at)}</time>
                <span className="browser-steps__words">
                  <span>{visibleText(step.failure ? tr('Nie wykonano: {step}', { step: words }) : words)}</span>
                  {step.url && <span className="browser-steps__more">{visibleText(step.url)}</span>}
                  {step.failure && <span className="browser-steps__more">{reason ? tr(reason) : visibleText(step.failure)}</span>}
                  {step.picture?.startsWith('data:image/') && <img className="browser-steps__picture" src={step.picture} alt="" loading="lazy" />}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </Dialog>
  );
}
