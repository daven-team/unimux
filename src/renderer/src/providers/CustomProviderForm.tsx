import { useState } from 'react';
import { newOwnProviderId, normalizeCustomProviders, type CustomProvider } from '../../../shared/providers';
import { saveOwnProvider } from '../../../shared/state';
import { useI18n } from '../i18n';
import { getS, update } from '../store';
import { Button, Dialog, Field, Input, SegmentedControl, Textarea } from '../ui';

/** The dialog of the user's own command: a new one, or `provider` being edited. `onSaved` gets its id. */
export function CustomProviderForm({ provider, onSaved, onClose }: { provider?: CustomProvider; onSaved: (id: CustomProvider['id']) => void; onClose: () => void }) {
  const { tr } = useI18n();
  const [name, setName] = useState(provider?.name ?? '');
  const [command, setCommand] = useState(provider?.command ?? '');
  const [args, setArgs] = useState((provider?.args ?? []).join('\n'));
  const [mode, setMode] = useState<CustomProvider['mode']>(provider?.mode ?? 'cli');
  const [loginCommand, setLoginCommand] = useState(provider?.loginCommand ?? '');
  /** Errors show once the form was sent. */
  const [sent, setSent] = useState(false);

  const save = () => {
    setSent(true);
    const id = provider?.id ?? newOwnProviderId('custom-', name, (getS().settings.customProviders ?? []).map((c) => c.id));
    const list = args.split('\n').map((arg) => arg.trim()).filter(Boolean);
    const [item] = normalizeCustomProviders([{ id, name, command, args: list, env: provider?.env ?? [], mode, loginCommand }]) ?? [];
    if (!item) return;
    update((s) => saveOwnProvider(s, item));
    onSaved(id);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={tr(provider ? 'Edytuj polecenie' : 'Dodaj własne polecenie')}
      testId="dialog-provider-custom"
      footer={<>
        <Button onClick={onClose}>{tr('Anuluj')}</Button>
        <Button variant="primary" type="submit" form="provider-custom-form" testId="provider-form-save">{tr(provider ? 'Zapisz' : 'Dodaj')}</Button>
      </>}
    >
      <form id="provider-custom-form" className="providers-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label={tr('Nazwa')} error={sent && !name.trim() ? tr('Podaj nazwę') : null}>
          <Input value={name} maxLength={80} testId="provider-form-name" onChange={setName} />
        </Field>
        <Field label={tr('Polecenie')} hint={tr('Nazwa programu, który uruchamiasz też w terminalu (jest w PATH), albo pełna ścieżka do niego.')} error={sent && !command.trim() ? tr('Podaj polecenie') : null}>
          <Input value={command} maxLength={1024} testId="provider-form-command" onChange={setCommand} />
        </Field>
        <Field label={tr('Argumenty')} hint={tr('Po jednym w wierszu.')}>
          <Textarea value={args} rows={2} autoGrow spellCheck={false} testId="provider-form-args" onChange={setArgs} />
        </Field>
        <div className="providers-choice">
          <span className="providers-choice-label">{tr('Gdzie działa')}</span>
          <SegmentedControl
            value={mode}
            ariaLabel={tr('Gdzie działa')}
            options={[{ value: 'cli', label: tr('Terminal') }, { value: 'acp', label: tr('Agent (ACP)') }, { value: 'both', label: tr('Terminal i agent') }]}
            onChange={setMode}
          />
        </div>
        <Field label={tr('Polecenie logowania')} hint={tr('Opcjonalne, np. {example}', { example: 'mycli login' })}>
          <Input value={loginCommand} maxLength={1024} testId="provider-form-login" onChange={setLoginCommand} />
        </Field>
      </form>
    </Dialog>
  );
}
