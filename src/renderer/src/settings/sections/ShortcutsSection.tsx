// Settings, section "Skróty klawiszowe": the search and a card for each group of shortcuts. Its rows are `shortcuts.<shortcut id>`,
// declared from SHORTCUT_DEFS in settings/registry.ts.
import { ShortcutsSettings } from '../../components/ShortcutsSettings';

export function ShortcutsSection() {
  return <ShortcutsSettings />;
}
