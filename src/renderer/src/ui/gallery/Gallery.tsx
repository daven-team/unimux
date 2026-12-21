// The component gallery of the check build (1.3.0): every primitive in every state on one page, for review, the axe test
// (test/gallery.test.ts), the screenshots (scripts/capture-gallery.mjs) and the palette check. Each primitive adds its own
// `sections/<name>.gallery.tsx`; there is no shared list to edit. Labels are plain English: the gallery never ships.
import type { GallerySection } from './types';
import './gallery.css';

const modules = import.meta.glob<{ section: GallerySection }>('./sections/*.gallery.tsx', { eager: true });

/** Every section, sorted by id (code-point order, so the order never depends on the locale). */
export const GALLERY_SECTIONS: readonly GallerySection[] = Object.values(modules)
  .map((m) => m.section)
  .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const anchor = (id: string) => `gallery-${id}`;

export function Gallery() {
  return (
    <div className="ui-gallery" data-testid="ui-gallery">
      <nav className="ui-gallery-nav" aria-label="Gallery sections">
        <ul className="ui-gallery-nav-list">
          {GALLERY_SECTIONS.map((s) => <li key={s.id}><a className="ui-gallery-nav-link" href={`#${anchor(s.id)}`}>{s.title}</a></li>)}
        </ul>
      </nav>
      <main className="ui-gallery-main">
        <h1 className="ui-gallery-heading">unimux components</h1>
        {GALLERY_SECTIONS.map((s) => (
          <section key={s.id} id={anchor(s.id)} className="ui-gallery-section" data-gallery-section={s.id} aria-labelledby={`${anchor(s.id)}-title`}>
            <h2 id={`${anchor(s.id)}-title`} className="ui-gallery-section-title">{s.title}</h2>
            {s.render()}
          </section>
        ))}
      </main>
    </div>
  );
}

export default Gallery;
