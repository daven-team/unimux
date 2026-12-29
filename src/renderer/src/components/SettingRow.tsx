import { createContext, useContext, type ReactNode } from 'react';
import { Card, ItemButton } from '../ui';
import { leaveSettings } from '../settings/openSettings';
import type { SettingsPageId } from '../settings/registry';
import '../settings/settings.css';

/** 1.3.0: the id of the Settings section a row is rendered in (SettingsPage provides it around each section). */
export const SettingsSectionContext = createContext<string | null>(null);

/**
 * The marks of a settings row for the search and deep links: `data-settings-row="<section>.<row>"` and the test id
 * `settings-row-<section>.<row>`. Outside Settings (no section around the row) it carries no marks.
 */
export function settingsRowAttrs(section: string | null, rowId: string): { 'data-settings-row'?: string; 'data-testid'?: string } {
  if (!section) return {};
  const id = `${section}.${rowId}`;
  return { 'data-settings-row': id, 'data-testid': `settings-row-${id}` };
}

/** `settingsRowAttrs` in the section the row is rendered in. */
export const useSettingsRowAttrs = (rowId: string) => settingsRowAttrs(useContext(SettingsSectionContext), rowId);

/**
 * One setting: its title and hint on the left, the control on the right. `rowId` is the row's id in its section: the
 * control's `htmlFor` without `settings-` (`settings-scrollback` is `scrollback`), else the kebab of its English title.
 */
export function SettingRow({ rowId, title, hint, htmlFor, children }: { rowId: string; title: ReactNode; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  const marks = useSettingsRowAttrs(rowId);
  return <div data-testid="setting-row" {...marks} className="setting-row">
    <div className="setting-copy">
      <label data-testid="setting-name" htmlFor={htmlFor}>{title}</label>
      {hint && <div className="setting-hint">{hint}</div>}
    </div>
    <div className="setting-control">{children}</div>
  </div>;
}

/** A settings row with a layout of its own (a heading over cards): a `<section>` with the row marks. */
export function SettingsRowSection({ rowId, className, children }: { rowId: string; className?: string; children: ReactNode }) {
  const marks = useSettingsRowAttrs(rowId);
  return <section {...marks} className={className}>{children}</section>;
}

/** Opens the page of a list inside the section (SettingsPage provides it). */
export const SettingsPageContext = createContext<(page: SettingsPageId) => void>(() => undefined);

/** The row a link or the search leads to, a new object for each time: a closed list opens for it (SettingsPage provides it). */
export const SettingsTargetContext = createContext<{ row: string | null } | null>(null);

/** Gives the keyboard a place when what had it is gone: the way back of a page, else the content (SettingsPage provides it). */
export const SettingsHomeContext = createContext<() => void>(() => undefined);

/** A row that opens a page, or with `onOpen` a place outside Settings: its title, what is there now and an arrow. The whole row is the button. */
export function SettingLink({ rowId, title, value, page, onOpen }: { rowId: string; title: string; value?: ReactNode; page?: SettingsPageId; onOpen?: () => void }) {
  const marks = useSettingsRowAttrs(rowId);
  const openPage = useContext(SettingsPageContext);
  return <div {...marks}>
    <ItemButton title={<span data-testid="setting-name">{title}</span>} meta={value === '' ? undefined : value}
      onClick={() => { if (page) { openPage(page); return; } leaveSettings(); onOpen?.(); }} />
  </div>;
}

/** A row that opens what stands under it; `children` stand beside it at the right (a button, a count). `body` is the id of what it opens. */
export function SettingDisclosure({ title, isOpen, body, onToggle, testId, marks, children }: { title: string; isOpen: boolean; body: string; onToggle: () => void; testId?: string; marks?: ReturnType<typeof settingsRowAttrs>; children?: ReactNode }) {
  return <div {...marks} className="setting-disclosure">
    <ItemButton title={title} aria-expanded={isOpen} aria-controls={isOpen ? body : undefined} testId={testId} onClick={onToggle} />
    {children}
  </div>;
}

/** The card of settings rows, one under another with a line between them. */
export function SettingsCard({ children }: { children: ReactNode }) {
  return <Card padding="rows" testId="settings-card">{children}</Card>;
}

/** A titled card of settings; a page with several topics shows several of them. */
export function SettingsGroup({ title, description, children }: { title?: ReactNode; description?: ReactNode; children: ReactNode }) {
  return <section data-testid="settings-group" className="settings-group">
    {title && <h3 data-testid="settings-group-title" className="settings-group-title">{title}</h3>}
    {description && <p className="settings-group-desc">{description}</p>}
    <SettingsCard>{children}</SettingsCard>
  </section>;
}
