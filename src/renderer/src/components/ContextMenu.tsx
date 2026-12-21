// The context menus moved to the design system (ui/ContextMenu.tsx, ui/Menu.tsx). This path re-exports the 1.2.8 API
// until DS-8.1 moves every caller: `MenuItem` here is still the 1.2.8 item shape.
export { closeMenu, ContextMenuHost, menuOwner, openMenu, openMenuAt, useMenuOwner, type MenuOptions } from '../ui/ContextMenu';
export type { LegacyMenuItem as MenuItem } from '../ui/types';
