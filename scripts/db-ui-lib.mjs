// What the real-app scripts of the databases share: the ways to things that wait behind "...", behind the plus and behind "Więcej".
const TAB = '[data-testid^="db-tab-"]:not([hidden])';
const FORM = '[data-testid="dialog-db-connection"]';

/** Helpers over `app` (launchApp of ssh-ui-lib.mjs). */
export function dbUi(app) {
  const has = (selector) => `!!document.querySelector(${JSON.stringify(selector)})`;
  const press = async (selector, what) => {
    await app.until(has(selector), what);
    await app.evaluate(`(document.querySelector(${JSON.stringify(selector)}).click(), true)`);
  };
  /** Opens a "..." and answers what `read` says about one of its items. */
  const item = async (button, action, read) => {
    await press(button, `"..." for ${action}`);
    await app.until(has(`[role=menu] [data-action="${action}"]`), `the menu item ${action}`);
    return app.evaluate(`(() => { const item = document.querySelector('[role=menu] [data-action="${action}"]'); ${read} })()`);
  };
  const choose = (button) => (action) => item(button, action, 'item.click(); return true;');
  const more = choose(`${TAB} [data-testid="db-more"]`);
  return {
    /** An item of "..." in the head of the database tab in front. */
    more,
    /** An item of "..." in the head of the right panel. */
    rightMore: choose('[data-testid="right-panel-more"]'),
    /** Writes the rows of the tab in front to a file. */
    async exportAs(format) {
      await more('export');
      await press(`[role=menu] [data-action="${format}"]`, `export as ${format}`);
    },
    /** Whether "save only after a commit" is on. */
    async isTxMode() {
      const isOn = await item(`${TAB} [data-testid="db-more"]`, 'txmode', "return item.getAttribute('aria-checked') === 'true';");
      await app.evaluate(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), true)`);
      await app.until(`!${has('[role=menu]')}`, 'the menu closed');
      return isOn;
    },
    /** The form of a new connection of `kind` ("PostgreSQL", "MySQL", "SQLite", "Redis"), its seldom used fields shown. */
    async newConnection(kind) {
      const start = `[...document.querySelectorAll('[data-testid="db-empty"] button')].find((b) => b.textContent === ${JSON.stringify(kind)})`;
      const radio = `[...document.querySelectorAll('${FORM} [role=radio]')].find((b) => b.textContent === ${JSON.stringify(kind)})`;
      if (!(await app.evaluate(`!!${start}`))) await press('[data-testid="db-new-connection"]', 'the plus of the databases');
      await app.until(`!!${start} || !!${radio}`, `the kind ${kind}`);
      await app.evaluate(`((${start} ?? ${radio}).click(), true)`);
      await app.until(has(FORM), 'the connection form');
      await app.evaluate(`(() => { const more = document.querySelector('${FORM} [data-testid="db-form-more"]'); if (more.getAttribute('aria-expanded') !== 'true') more.click(); return true; })()`);
      await app.until(has(`${FORM} [data-testid="db-field-name"]`), 'the seldom used fields');
    },
  };
}
