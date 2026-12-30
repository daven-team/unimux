/** What an agent of the user is called, how it looks and what it helps with. Each field saves by itself. */
import { AgentAvatar } from '../../agent/AgentAvatar';
import { faceColor, faceOf, MAX_DISPLAY_NAME, MAX_TITLE } from '../../agent/agentFace';
import { useI18n } from '../../i18n';
import { Field } from '../../ui/Field';
import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Textarea';
import { changeAgent, typeInto } from '../agentFile';
import { hexColor, nameOf, purposeOf, type AgentForm } from '../agentForm';
import { FacePicker } from '../FacePicker';
import { useTypedField, type FilePageProps } from './fileParts';
import { PanelPage } from './PanelPage';

const MAX_DESCRIPTION = 1024;

export function NamePage({ agentRef, file, form, entry, notice, onBack }: FilePageProps) {
  const { tr } = useI18n();
  const name = useTypedField(agentRef, 'name');
  const purpose = useTypedField(agentRef, 'purpose');
  const face = faceOf(form.icon, form.name, form.description);
  const color = faceColor(hexColor(form.color), entry.def.color, form.name);
  /** The user gave the field a text of the ready agent in another language, and it is shown in that of the app. */
  const hint = (field: 'name' | 'purpose', shown: string) => (
    !file.typed[field] && file.translated[field] === shown ? tr('Ten tekst należy do gotowego agenta, więc jest w języku aplikacji. Każdy inny zostanie tak, jak go wpiszesz.') : undefined
  );
  const save = (part: Partial<AgentForm>) => void changeAgent(agentRef, (now) => ({ ...now, ...part }));
  return (
    <PanelPage title={tr('Nazwa i wygląd')} notice={notice} onBack={onBack}>
      <Field label={tr('Nazwa')} hint={hint('name', nameOf(form))}>
        <Input value={file.typed.name?.text ?? nameOf(form)} maxLength={MAX_DISPLAY_NAME} onChange={(text) => typeInto(agentRef, 'name', text)} testId="agent-panel-name" data-first-focus {...name} />
      </Field>
      <Field label={tr('W czym pomaga')} hint={hint('purpose', purposeOf(form))}>
        <Textarea
          value={file.typed.purpose?.text ?? purposeOf(form)}
          rows={2}
          autoGrow
          maxRows={6}
          maxLength={form.title.trim() ? MAX_TITLE : MAX_DESCRIPTION}
          onChange={(text) => typeInto(agentRef, 'purpose', text)}
          testId="agent-panel-purpose"
          {...purpose}
        />
      </Field>
      <div className="agent-panel__look">
        <AgentAvatar agent={{ provider: form.provider, face, color, builtin: false }} size="start" />
        <FacePicker face={face} color={color} onFace={(icon) => save({ icon })} onColor={(own) => save({ color: own })} />
      </div>
    </PanelPage>
  );
}
