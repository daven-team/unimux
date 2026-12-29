// Gallery: detail. DetailForm in the right panel and in the work, "Więcej" closed and opened by an error, the examples (one is
// only the start of a message), the rows to choose from in their three modes and Problem, with long German texts at 320 px.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Button } from '../../Button';
import { ChoiceList, type ChoiceListProps } from '../../ChoiceList';
import { DetailForm, FormGroup, FormMore, FormRow } from '../../DetailForm';
import { ExampleList } from '../../ExampleList';
import { Field } from '../../Field';
import { Icon } from '../../Icon';
import { Input } from '../../Input';
import { Problem } from '../../Problem';
import { Select } from '../../Select';
import type { GallerySection } from '../types';

const NARROW = 320;
const side: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 'var(--space-6)' };
const box: CSSProperties = { display: 'flex', boxSizing: 'border-box', border: '1px solid var(--border-subtle)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' };
const column: CSSProperties = { display: 'grid', gap: 'var(--space-5)' };
const noop = () => {};
const hints = { send: 'Sends at once. Shift+Enter puts it into the field.', fill: 'Puts it into the field.' };

/** A connection as a real form: an empty host, or a port that is no number, is wrong only after the button was used. */
function Connection({ name, german = false, wrongMore = false, problem }: { name: string; german?: boolean; wrongMore?: boolean; problem?: ReactNode }) {
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [timeout, setTimeoutValue] = useState(wrongMore ? 'zwei Minuten' : '');
  const [isTried, setTried] = useState(wrongMore);
  const text = (en: string, de: string) => (german ? de : en);
  const wrongTimeout = isTried && timeout !== '' && !/^\d+$/.test(timeout);
  return (
    <DetailForm
      aria-label={name}
      submitLabel={text('Connect', 'Verbindung herstellen')}
      onSubmit={() => setTried(true)}
      secondary={<Button variant="ghost" onClick={noop}>{text('Test', 'Testen')}</Button>}
      problem={problem}
    >
      <FormRow narrowLast>
        <Field label="Host" error={isTried && !host ? text('Enter an address', 'Geben Sie eine Adresse ein') : null}><Input value={host} onChange={setHost} /></Field>
        <Field label="Port"><Input value={port} onChange={setPort} /></Field>
      </FormRow>
      <FormGroup title={text('Sign-in', 'Anmeldedaten')}>
        <FormRow>
          <Field label={text('User', 'Benutzername')}><Input value={user} onChange={setUser} /></Field>
          <Field label={text('Password', 'Kennwort')}><Input type="password" value={password} onChange={setPassword} /></Field>
        </FormRow>
      </FormGroup>
      <FormMore invalid={wrongTimeout}>
        <Field label={text('Encryption', 'Verschlüsselung')}><Select value="prefer" onChange={noop}><option value="prefer">{text('When the server can', 'Wenn der Server sie unterstützt')}</option></Select></Field>
        <Field label={text('Query timeout', 'Zeitlimit für Abfragen in Sekunden')} error={wrongTimeout ? text('Enter a number', 'Geben Sie eine Zahl ein') : null}><Input value={timeout} onChange={setTimeoutValue} /></Field>
      </FormMore>
    </DetailForm>
  );
}

function Examples() {
  const [said, setSaid] = useState('');
  return (
    <div style={{ ...column, width: 520 }}>
      <ExampleList ariaLabel="Examples" hints={hints} examples={['Show me around this project', 'Check my changes and point out the bugs', 'Write a test for:']} onSend={(text) => setSaid(`Sent: ${text}`)} onFill={(text) => setSaid(`In the field: ${text}`)} />
      <output className="ui-gallery-value">{said || 'Nothing yet'}</output>
    </div>
  );
}

const NEXT = [
  { id: 'bugs', label: 'Check my changes and point out mistakes', about: 'Changed files: 3, e.g. App.tsx', keepsRoom: true },
  { id: 'tour', label: 'Show me around this project', keepsRoom: true },
  { id: 'look', label: 'Look around and suggest first tasks', about: 'The agent reads the project. It is a normal message and uses a bit of your limit.' },
];
const BASES = [{ id: 'pg', label: 'PostgreSQL', about: 'Ein eigener Server, für mehrere Benutzer gleichzeitig' }, { id: 'lite', label: 'SQLite' }];

function Choices({ german = false, start = [], ...rest }: { german?: boolean; start?: readonly string[] } & Partial<ChoiceListProps> & Pick<ChoiceListProps, 'mode'>) {
  const [picked, setPicked] = useState(start);
  const toggle = (id: string) => setPicked((all) => (rest.mode === 'one' ? [id] : all.includes(id) ? all.filter((one) => one !== id) : [...all, id]));
  return (
    <ChoiceList
      ariaLabel={german ? 'Welche Datenbank?' : 'What next?'} options={german ? BASES : NEXT.map((option) => ({ ...option, icon: rest.mode === 'act' ? 'send' : undefined }))}
      picked={picked} onPick={rest.mode === 'act' ? noop : toggle} {...rest}
    />
  );
}

const RAW = 'Error: connect ECONNREFUSED 127.0.0.1:5432\n    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)\n    code: ECONNREFUSED';

export const section: GallerySection = {
  id: 'detail',
  title: 'Detail: form, examples, problem',
  render: () => (
    <>
      <h3 className="ui-gallery-group-title">DetailForm in the work</h3>
      <div style={{ ...box, width: 900, height: 420 }}><Connection name="Connection in the work" /></div>
      <h3 className="ui-gallery-group-title">DetailForm in the right panel</h3>
      <div style={side}>
        <div style={{ ...box, width: NARROW, height: 480, background: 'var(--surface-sidebar)' }}><Connection name="Connection in the panel" /></div>
        <div style={{ ...box, width: NARROW, height: 520, background: 'var(--surface-sidebar)' }}><Connection name="Verbindung" german wrongMore problem={<Problem raw={RAW}>Der Server hat die Verbindung abgelehnt.</Problem>} /></div>
      </div>
      <h3 className="ui-gallery-group-title">ExampleList</h3>
      <div style={side}>
        <Examples />
        <div style={{ width: NARROW }}>
          <ExampleList ariaLabel="Beispiele" examples={['Zeig mir in einem Diagramm meine Commits der letzten vierzehn Tage', 'Zeichenkettenverkettungsoperatorüberladungsbeispiel erklären', 'Fasse die Datei {{Datei}} zusammen']} onSend={noop} onFill={noop} hints={hints} />
        </div>
        <div style={{ width: NARROW }}><ExampleList disabled ariaLabel="Examples while it works" examples={['Prüfe meine Änderungen']} onSend={noop} onFill={noop} hints={hints} /></div>
      </div>
      <h3 className="ui-gallery-group-title">ChoiceList</h3>
      <div style={side}>
        <div style={{ width: 520 }}><Choices mode="act" /></div>
        <div style={{ width: NARROW }}><Choices mode="one" german start={['pg']} own={{ label: 'Etwas anderes', words: '', onWrite: noop }} /></div>
        <div style={{ width: NARROW }}><Choices mode="many" german start={['lite']} own={{ label: 'Etwas anderes', words: 'MySQL, weil der Kunde es so will', onWrite: noop }} /></div>
        <div style={{ width: NARROW }}><Choices mode="act" disabled /></div>
      </div>
      <h3 className="ui-gallery-group-title">Problem</h3>
      <div style={side}>
        <div style={{ ...column, width: 640 }}>
          <Problem announce={false} action={{ label: 'Try again', onClick: noop }} raw={RAW} onCopyDiagnostics={noop}>Claude Code did not answer.</Problem>
          <Problem announce={false} action={{ label: 'Sign in', onClick: noop }}>Sign in to Claude Code to write on.</Problem>
          <Problem announce={false} mark={<Icon name="clock" size={16} />} action={{ label: 'Resume at 14:30', onClick: noop }}>The Claude limit is used up. It renews at 14:30.</Problem>
        </div>
        <div style={{ width: NARROW }}>
          <Problem announce={false} action={{ label: 'Erneut versuchen', onClick: noop }} raw={RAW} onCopyDiagnostics={noop}>Die Unterhaltung konnte nicht vollständig geladen werden.</Problem>
        </div>
      </div>
    </>
  ),
};
