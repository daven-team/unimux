// Shared types of the design system primitives (contract 9.3).
import type { ReactNode } from 'react';
import type { IconName } from './icons/registry';

export type { IconName };

/** Control size: heights come from --control-h-sm|md|lg. */
export type Size = 'sm' | 'md' | 'lg';

/** Colour role of chips, badges, meters and toasts; 'provider' takes the provider's own colour. */
export type Tone = 'neutral' | 'accent' | 'ok' | 'warning' | 'danger' | 'provider';

/** A provider id; a local alias until DS-8.1 imports it from src/shared/providers.ts. */
export type ProviderId = string;

/** Props every primitive takes: a test id (rendered as data-testid) and a class for layout only (never colour). */
export type CommonProps = { testId?: string; className?: string };

/** One row of a Menu or ContextMenu: an action, a separator, a section header or a row of colour swatches. */
export type MenuItem =
  | {
      id: string;
      label: string;
      icon?: IconName;
      shortcut?: string;
      checked?: boolean;
      disabled?: boolean;
      danger?: boolean;
      testId?: string;
      /** A colour dot in front of the label (group and tab colours). */
      swatch?: string;
      onSelect?(): void;
      submenu?: MenuItem[];
      /** Internal: the ReactNode icon of a 1.2.8 item (normalizeMenuItems), until DS-8.1 moves every caller to `icon`. */
      iconNode?: ReactNode;
    }
  | { separator: true }
  | { header: string }
  | { colors: readonly string[]; onPick(color: string): void };

/**
 * A 1.2.8 menu item (the old `components/ContextMenu.tsx` union), still accepted by `openMenu` and `openMenuAt` until DS-8.1.
 * color: a small swatch before the label. icon: a 14 px icon node before the label. testId: the item's own data-testid
 * instead of the shared one. submenu: opened at the item's right on hover, click, Enter or Right (Left goes back).
 */
export type LegacyMenuItem =
  | { label: string; onClick: () => void; danger?: boolean; hint?: string; disabled?: boolean; color?: string; icon?: ReactNode; testId?: string }
  | { sep: true }
  | { header: string }
  | { colors: string[]; onPick: (color: string) => void }
  | { label: string; submenu: LegacyMenuItem[]; disabled?: boolean; icon?: ReactNode };
