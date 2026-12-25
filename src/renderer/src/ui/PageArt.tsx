// PageArt: the quiet drawings of empty pages. Our motif is the rounded tile of the grid. Colours come from tokens alone, the
// one touch of the accent marks what the page is about, and nothing moves but one short fade. Not exported from ui/index
// (see PageFrame.tsx); a large drawing for the whole page goes into `behind` of its state.
import type { ReactNode } from 'react';
import { cx } from './cx';
import './PageArt.css';

export type PageArtName = 'dashboard' | 'skills' | 'usage';

/** Tiles of different sizes: one with bars, one with a line, one with a number that is not there yet. */
function Dashboard() {
  return (
    <>
      <rect className="ui-page-art__tile" x="24" y="18" width="108" height="72" rx="10" />
      <path className="ui-page-art__bar" d="M44 74V58M62 74V46M80 74V62" />
      <path className="ui-page-art__bar ui-page-art__touch" d="M98 74V36" />
      <rect className="ui-page-art__tile" x="142" y="18" width="74" height="50" rx="10" />
      <path className="ui-page-art__line" d="M156 52l12-10 11 6 21-17" />
      <rect className="ui-page-art__tile" x="24" y="100" width="58" height="42" rx="10" />
      <path className="ui-page-art__text" d="M38 116h14M38 127h28" />
      <rect className="ui-page-art__tile" x="92" y="100" width="40" height="42" rx="10" />
      <rect className="ui-page-art__tile" x="142" y="78" width="74" height="64" rx="10" />
      <path className="ui-page-art__text" d="M156 96h46M156 109h46M156 122h26" />
    </>
  );
}

/** Three sheets, one behind the other; the front one has a folded corner. */
function Skills() {
  return (
    <>
      <rect className="ui-page-art__tile" x="100" y="14" width="86" height="106" rx="10" />
      <rect className="ui-page-art__tile" x="82" y="24" width="86" height="106" rx="10" />
      <path className="ui-page-art__tile" d="M74 34h48l28 28v68a10 10 0 0 1-10 10H74a10 10 0 0 1-10-10V44a10 10 0 0 1 10-10z" />
      <path className="ui-page-art__fold" d="M122 34v18a10 10 0 0 0 10 10h18z" />
      <path className="ui-page-art__text" d="M80 82h54M80 98h54M80 114h32" />
    </>
  );
}

/** A low row of soft bars on one line. */
function Usage() {
  return (
    <>
      <path className="ui-page-art__soft" d="M40 126V108M62 126V94M84 126V102M106 126V78M128 126V88M172 126V72M194 126V96" />
      <path className="ui-page-art__soft ui-page-art__touch" d="M150 126V52" />
      <path className="ui-page-art__line" d="M24 142h192" />
    </>
  );
}

const ART: Record<PageArtName, () => ReactNode> = { dashboard: Dashboard, skills: Skills, usage: Usage };

/** The drawing of an empty page, for `art` of its state. */
export function PageArt({ name, className }: { name: PageArtName; className?: string }) {
  const Drawing = ART[name];
  return <svg className={cx('ui-page-art', className)} viewBox="0 0 240 160" aria-hidden="true" focusable="false" data-page-art={name}><Drawing /></svg>;
}
