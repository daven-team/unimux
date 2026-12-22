import { useEffect, useState } from 'react';
import { translate } from '../../../shared/i18n';
import { detectLanguage, isLanguage, LANGUAGES } from '../../../shared/languages';
import { updateSettings } from '../../../shared/state';
import { update } from '../store';
import { pickLanguage } from '../i18n';
import { Logo } from './Brand';
import { Button, Card, Field, Select } from '../ui';
import './languageSetup.css';

export function LanguageSetup() {
  const [language, setLanguage] = useState(() => detectLanguage(navigator.languages));
  const tr = (key: Parameters<typeof translate>[1]) => translate(language, key);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  return (
    <div className="app">
      <div className="titlebar language-titlebar"><Logo size={18} /><span>unimux</span></div>
      <main data-testid="language-setup" className="language-setup">
        <Card className="language-card">
          <form onSubmit={(event) => {
            event.preventDefault();
            update((state) => updateSettings(state, { language }));
          }}>
            <Logo size={52} />
            <h1>{tr('Witaj w unimux')}</h1>
            <p>{tr('Wybierz język aplikacji. Możesz go później zmienić w ustawieniach.')}</p>
            <Field label={tr('Wybierz język')} htmlFor="setup-language" className="language-field">
              <Select autoFocus value={language} onChange={(event) => {
                // The preview switches once the language's texts have loaded (the system language is loaded at start).
                if (isLanguage(event.target.value)) pickLanguage(event.target.value, setLanguage);
              }}>
                {LANGUAGES.map((option) => <option key={option.code} value={option.code} lang={option.code}>{option.name}</option>)}
              </Select>
            </Field>
            <Button variant="primary" size="lg" type="submit" className="language-continue">{tr('Kontynuuj')}</Button>
          </form>
        </Card>
      </main>
    </div>
  );
}
