// The menu bar of the title bar: the logo, which is the menu of the app itself, then File, Edit and View. The menus are the
// app's context menus (ContextMenu.tsx); their items come from appMenu.ts. A press opens a menu without taking the keyboard
// from the editor, field or terminal that has it, so the Edit items act on that place. While one menu is open, pointing at
// another title opens it, and Left / Right move between them. In a narrow title bar only the logo is left, and its menu has the
// others in it.
import { useRef, useSyncExternalStore, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { Button } from '../ui/Button';
import { cx } from '../ui/cx';
import { closeMenu, menuOwner, openMenuAt, useMenuOwner } from '../ui/ContextMenu';
import { foldedItems, MENU_IDS, menuItems, menuTitle, rememberFocus, type MenuId } from '../appMenu';

const OWNER = 'menubar:';
/** The whole bar needs up to 700 px: measured in all six languages, with the mark of an update that waits. Only a zoomed page is narrower. */
const NARROW = '(max-width: 699px)';
const isNarrow = (): boolean => window.matchMedia?.(NARROW).matches === true;
function onNarrow(listener: () => void): () => void {
  const query = window.matchMedia?.(NARROW);
  const change = (): void => {
    // The title that has the keyboard, or whose menu is open, may be gone in a moment: the logo stays.
    if (menuOwner()?.startsWith(OWNER)) closeMenu();
    document.activeElement?.closest('[data-menubar]')?.querySelector<HTMLElement>('[data-menu="app"]')?.focus();
    listener();
  };
  query?.addEventListener('change', change);
  return () => query?.removeEventListener('change', change);
}

export function MenuBar({ logo, onLogoPress }: { logo: ReactNode; onLogoPress: () => void }) {
  const { tr } = useI18n(); // the titles follow the language
  const owner = useMenuOwner();
  const isFolded = useSyncExternalStore(onNarrow, isNarrow);
  const open = owner?.startsWith(OWNER) ? (owner.slice(OWNER.length) as MenuId) : null;
  const buttons = useRef<Partial<Record<MenuId, HTMLButtonElement | null>>>({});
  const show = (id: MenuId) => {
    const el = buttons.current[id];
    if (!el) return;
    const side = (dir: -1 | 1) => show(MENU_IDS[(MENU_IDS.indexOf(id) + dir + MENU_IDS.length) % MENU_IDS.length]);
    openMenuAt(el, isFolded ? foldedItems() : menuItems(id), { owner: OWNER + id, onSide: isFolded ? undefined : side });
  };
  return (
    <div className="menubar no-drag" role="menubar" aria-label={tr('Menu aplikacji')} data-menubar="">
      {(isFolded ? MENU_IDS.slice(0, 1) : MENU_IDS).map((id) => (
        <Button
          key={id}
          ref={(el) => { buttons.current[id] = el; }}
          variant="ghost"
          size={id === 'app' ? 'md' : 'sm'}
          testId={id === 'app' ? 'brand-trigger' : undefined}
          aria-label={id === 'app' ? menuTitle(id) : undefined}
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={open === id}
          // The open menu's title keeps the pressed look of the Button while its menu is up.
          className={cx(id === 'app' ? 'brand-trigger' : 'menubar-item', open === id && 'is-active')}
          data-menu={id}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            if (id === 'app') onLogoPress();
            e.preventDefault(); // the keyboard stays where it is (the Edit items act there)
            if (!menuOwner()?.startsWith(OWNER)) rememberFocus();
            if (open === id) closeMenu();
            else show(id);
          }}
          onMouseEnter={() => { if (open && open !== id) show(id); }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'ArrowDown') return;
            e.preventDefault();
            show(id);
          }}
        >
          {id === 'app' ? logo : menuTitle(id)}
        </Button>
      ))}
    </div>
  );
}
