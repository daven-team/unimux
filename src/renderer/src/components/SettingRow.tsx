import { createContext, useContext, type ReactNode } from 'react';

/** 1.3.0: the id of the Settings section a row is rendered in (SettingsPage provides it around each section). */
export const SettingsSectionContext = createContext<string | null>(null);

/**
 * 1.3.0: the query of the Settings search box while one is typed ('' otherwise). The shortcuts list filters itself by it
 * and the agent profiles hide their "add" button while it is set.
 */
export const SettingsQueryContext = createContext('');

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
 * control's `htmlFor` without `settings-` (`settings-font-size` is `font-size`), else the kebab of its English title.
 */
export function SettingRow({ rowId, title, hint, htmlFor, children }: { rowId: string; title: ReactNode; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  const marks = useSettingsRowAttrs(rowId);
  return <div data-testid="setting-row" {...marks} className="setting-row">
    <div className="setting-copy">
      <label htmlFor={htmlFor}>{title}</label>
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

/** A titled card of settings; a page with several topics shows several of them. */
export function SettingsGroup({ title, description, children }: { title?: ReactNode; description?: ReactNode; children: ReactNode }) {
  return <section data-testid="settings-group" className="settings-group">
    {title && <h3 data-testid="settings-group-title" className="settings-group-title">{title}</h3>}
    {description && <p className="settings-group-desc">{description}</p>}
    <div data-testid="settings-card" className="settings-card">{children}</div>
  </section>;
}
