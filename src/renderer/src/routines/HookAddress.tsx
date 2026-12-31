/** How something outside starts an automation with a webhook: its address, the same as a command, and the token the address wants. */
import { useState } from 'react';
import { updateSettings } from '../../../shared/state';
import { useI18n } from '../i18n';
import { update, useStore } from '../store';
import { Button, Callout, CodeBox, IconButton, Skeleton, useConfirm } from '../ui';
import { pageWords } from './pageWords';
import { useRoutineData } from './routineActions';
import './hookAddress.css';

function Part({ label, buttons, children, onCopy, testId }: { label: string; buttons?: React.ReactNode; children: string; onCopy: () => void; testId: string }) {
  return (
    <div className="hook-address__part">
      <div className="hook-address__head"><span className="ui-field__label">{label}</span>{buttons}</div>
      <CodeBox label={label} onPage testId={testId} onCopy={onCopy}>{children}</CodeBox>
    </div>
  );
}

const DOTS = '\u2022'.repeat(24);

/** `routineId`: a saved automation with a webhook. The token is read when this shows and is kept nowhere else in the window. */
export function HookAddress({ routineId }: { routineId: string }) {
  const { tr, errorText } = useI18n();
  const confirm = useConfirm();
  const chosenPort = useStore((st) => st.s.settings.webhookPort);
  const { data, failed, reload } = useRoutineData(() => window.mc.routines.hook(routineId), `${routineId} ${chosenPort ?? ''}`);
  const [isShown, setShown] = useState(false);
  const [renewError, setRenewError] = useState<string | null>(null);
  const copy = (text: string) => () => window.mc.clipboardWrite(text);

  if (!data && !failed) return <Skeleton height={96} radius="lg" />;
  if (!data?.ok || data.url === undefined || data.token === undefined) {
    return (
      <Callout tone="danger" testId="routine-hook-error" actions={<Button size="sm" onClick={reload}>{tr('Spróbuj ponownie')}</Button>}>
        {data?.error ? errorText(pageWords(data.error)) : tr('Nie udało się wczytać adresu.')}
      </Callout>
    );
  }
  const { url, command, token, port, freePort } = data;

  async function renew(): Promise<void> {
    if (!await confirm({ title: tr('Utworzyć nowy token?'), message: tr('Stary przestanie działać, więc zmień go wszędzie, gdzie go używasz.'), confirmLabel: tr('Nowy token'), tone: 'danger' })) return;
    const answer = await window.mc.routines.hook(routineId, true).catch(() => null);
    setRenewError(answer?.ok ? null : answer?.error ?? 'Nie udało się zapisać automatyzacji.');
    reload();
  }

  return (
    <div className="hook-address" data-testid="routine-hook">
      {freePort !== undefined && (
        <Callout tone="warning" testId="routine-hook-taken" actions={<Button size="sm" testId="routine-hook-port" onClick={() => update((s) => updateSettings(s, { webhookPort: freePort }))}>{tr('Użyj portu {port}', { port: freePort })}</Button>}>
          {tr('Port {port} zajmuje inny program, więc ten adres teraz nie działa.', { port: port ?? '' })}
        </Callout>
      )}
      <Part label={tr('Adres (POST)')} testId="routine-hook-url" onCopy={copy(url)}>{url}</Part>
      <Part
        label={tr('Token (Authorization: Bearer)')}
        testId="routine-hook-token"
        onCopy={copy(token)}
        buttons={<>
          <IconButton icon={isShown ? 'eye-off' : 'eye'} size="sm" label={tr(isShown ? 'Ukryj token' : 'Pokaż token')} testId="routine-hook-show" onClick={() => setShown(!isShown)} />
          <IconButton icon="refresh" size="sm" label={tr('Nowy token')} testId="routine-hook-renew" onClick={() => void renew()} />
        </>}
      >
        {isShown ? token : DOTS}
      </Part>
      {command !== undefined && <Part label={tr('Polecenie w terminalu, bez tokenu')} testId="routine-hook-command" onCopy={copy(command)}>{command}</Part>}
      {renewError !== null && <p className="ui-field__error" role="alert">{errorText(pageWords(renewError))}</p>}
      <p className="automation-quiet">{tr('Ten adres działa tylko na tym komputerze.')}</p>
    </div>
  );
}
