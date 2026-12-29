// Shared types of the design system primitives (contract 9.3).
import type { MouseEvent, ReactNode } from 'react';
import type { ProviderId } from '../../../shared/providers';
import type { IconName } from './icons/registry';

export type { IconName, ProviderId };

/** Control size: heights come from --control-h-sm|md|lg. */
export type Size = 'sm' | 'md' | 'lg';

/** `xs` stands in a row of data (--row-h) or in the bar at the bottom, where a control of another size would reach over what is beside it. */
export type IconButtonSize = Size | 'xs';

/** Colour role of chips, badges, meters and toasts; 'provider' takes the provider's own colour. */
export type Tone = 'neutral' | 'accent' | 'ok' | 'warning' | 'danger' | 'provider';

/** Props every primitive takes: a test id (rendered as data-testid) and a class for layout only (never colour). */
export type CommonProps = { testId?: string; className?: string };

/** A button given as data: the main action of a head, a page or a failure (drawn by ActionButton). */
export type Action = {
  /** What it does, for scripts and tests (`data-action`). */
  id?: string;
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  icon?: IconName;
  loading?: boolean;
  /** See `ButtonProps.keepsFocus`. */
  keepsFocus?: boolean;
  disabled?: boolean;
  title?: string;
  testId?: string;
};

/** One row of a Menu or ContextMenu: an action, a separator, a section header or a row of colour swatches. */
export type MenuItem =
  | {
      id: string;
      label: string;
      /** A line under the label that says what the choice means. */
      description?: string;
      icon?: IconName;
      /** A picture in the place of the icon (the face of an agent). */
      media?: ReactNode;
      shortcut?: string;
      checked?: boolean;
      disabled?: boolean;
      danger?: boolean;
      testId?: string;
      /** A colour dot in front of the label (group and tab colours). */
      swatch?: string;
      onSelect?(): void;
      submenu?: MenuItem[];
    }
  | { separator: true }
  | { header: string }
  | { colors: readonly string[]; onPick(color: string): void };
