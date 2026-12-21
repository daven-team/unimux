import { useState } from 'react';
import { envNameError } from '../../../shared/providerEnv';
import { isEndpointUrl, newOwnProviderId, normalizeDefaultModel, normalizeEndpoints, type EndpointProvider } from '../../../shared/providers';
import { saveOwnProvider } from '../../../shared/state';
import { useI18n } from '../i18n';
import { getS, update } from '../store';
import { Button, Dialog, Field, Input, SegmentedControl } from '../ui';

/** A name no CLI reads on its own: OPENAI_API_KEY would also reach OpenCode's own OpenAI provider. */
const DEFAULT_KEY_NAME = 'ENDPOINT_API_KEY';

/** The dialog of an OpenAI or Anthropic compatible endpoint: a new one, or `endpoint` being edited. `onSaved` gets its id. */
export function EndpointForm({ endpoint, onSaved, onClose }: { endpoint?: EndpointProvider; onSaved: (id: EndpointProvider['id']) => void; onClose: () => void }) {
  const { tr } = useI18n();
  const [name, setName] = useState(endpoint?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(endpoint?.baseUrl ?? '');
  const [api, setApi] = useState<EndpointProvider['api']>(endpoint?.api ?? 'openai');
  const [model, setModel] = useState(endpoint?.model ?? '');
  const [keyName, setKeyName] = useState(endpoint ? endpoint.secretEnv[0] ?? '' : DEFAULT_KEY_NAME);
  /** Errors show once the form was sent. */
  const [sent, setSent] = useState(false);
  const key = keyName.trim();
  const keyError = key ? envNameError(key, endpoint?.id ?? 'endpoint-', []) : null;

  const save = () => {
    setSent(true);
    if (keyError) return;
    const id = endpoint?.id ?? newOwnProviderId('endpoint-', name, (getS().settings.endpoints ?? []).map((e) => e.id));
    const secretEnv = [...(key ? [key] : []), ...(endpoint?.secretEnv.slice(1) ?? [])];
    const [item] = normalizeEndpoints([{ id, name, baseUrl, api, model, secretEnv }]) ?? [];
    if (!item) return;
    update((s) => saveOwnProvider(s, item));
    onSaved(id);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={tr(endpoint ? 'Edytuj punkt końcowy' : 'Dodaj punkt końcowy')}
      testId="dialog-provider-endpoint"
      footer={<>
        <Button onClick={onClose}>{tr('Anuluj')}</Button>
        <Button variant="primary" type="submit" form="provider-endpoint-form" testId="provider-form-save">{tr(endpoint ? 'Zapisz' : 'Dodaj')}</Button>
      </>}
    >
      <form id="provider-endpoint-form" className="providers-form" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        <Field label={tr('Nazwa')} error={sent && !name.trim() ? tr('Podaj nazwę') : null}>
          <Input value={name} maxLength={80} testId="provider-form-name" onChange={setName} />
        </Field>
        <Field label={tr('Adres bazowy')} error={sent && !isEndpointUrl(baseUrl) ? tr('Podaj adres http lub https') : null}>
          <Input type="url" value={baseUrl} maxLength={2048} placeholder="https://example.com/v1" testId="provider-form-url" onChange={setBaseUrl} />
        </Field>
        <div className="providers-choice">
          <span className="providers-choice-label">{tr('Rodzaj API')}</span>
          <SegmentedControl
            value={api}
            ariaLabel={tr('Rodzaj API')}
            options={[{ value: 'openai', label: tr('Zgodne z OpenAI') }, { value: 'anthropic', label: tr('Zgodne z Anthropic') }]}
            onChange={setApi}
          />
        </div>
        <Field label={tr('Model')} error={sent && !normalizeDefaultModel(model) ? tr('Nieprawidłowa nazwa modelu') : null}>
          <Input value={model} testId="provider-form-model" onChange={setModel} />
        </Field>
        <Field
          label={tr('Zmienna z kluczem API')}
          hint={tr('Klucz wpiszesz potem w sekcji „Środowisko”. Zostaw puste, gdy klucz nie jest potrzebny.')}
          error={sent && keyError ? tr(keyError) : null}
        >
          <Input value={keyName} testId="provider-form-key" onChange={setKeyName} />
        </Field>
      </form>
    </Dialog>
  );
}
