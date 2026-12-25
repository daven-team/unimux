// The forms of new things in the work: every open one stays mounted, the one in front shows.
import { LazyScreen } from '../components/LazyScreen';
import { useI18n } from '../i18n';
import { NEW_FORMS, NewFormContext } from './formRegistry';
import { useForms } from './formStore';
import './formHost.css';

export function FormHost({ active }: { active: boolean }) {
  const { tr } = useI18n();
  const { open, front } = useForms();
  return open.map((form) => {
    const { title, load } = NEW_FORMS[form.kind];
    return (
      <section key={form.kind} className="new-form" data-testid={`new-form-${form.kind}`} aria-label={tr(title)} hidden={!active || form.kind !== front}>
        <div className="new-form__body">
          <h1 className="new-form__title">{tr(title)}</h1>
          {load && <NewFormContext.Provider value={form}><LazyScreen load={load} /></NewFormContext.Provider>}
        </div>
      </section>
    );
  });
}
