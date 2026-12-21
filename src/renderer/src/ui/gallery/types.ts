import type { ReactNode } from 'react';

/** One gallery section: every file `sections/<name>.gallery.tsx` exports `section` of this shape. */
export interface GallerySection {
  /** Stable id: the `data-gallery-section` value, the anchor and the screenshot name; sections are sorted by it. */
  id: string;
  /** Plain English title (check build only, never translated). */
  title: string;
  render(): ReactNode;
}
