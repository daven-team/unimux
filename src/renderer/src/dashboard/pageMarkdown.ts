// The Markdown of a dashboard page as sanitized markup: the rules of every Markdown preview, plus places for its charts
// (PageView draws them) and boxes that say which pictures were not loaded.
import { renderMarkdown } from '../components/MarkdownPreview';
import { tr } from '../i18n';

const IMAGE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11v9h-11z"/><path d="M5.6 6.4a.9.9 0 1 0 0 .01"/><path d="M2.5 11.5l3.5-3.5 2.5 2.5 2-2 3 3"/></svg>';

/** The markup of a page; `charts[n]` is the source of the chart that belongs in the element with `data-chart="n"`. */
export function renderPageMarkdown(text: string): { html: string; charts: string[] } {
  const root = document.createElement('div');
  root.innerHTML = renderMarkdown(text, { copyLabel: tr('Kopiuj kod') }, undefined, { markImages: true });
  const charts: string[] = [];
  root.querySelectorAll('pre > code.language-chart').forEach((code) => {
    const slot = document.createElement('div');
    slot.className = 'dash-chart-slot';
    slot.dataset.chart = String(charts.length);
    charts.push(code.textContent ?? '');
    (code.closest('.md-code') ?? code.parentElement!).replaceWith(slot);
  });
  root.querySelectorAll('[data-blocked-image]').forEach((image) => {
    const alt = image.textContent ?? '';
    const label = document.createElement('span');
    // Only a picture with an address of the web is a link.
    label.textContent = image.hasAttribute('href') ? tr('Obraz: {alt} (kliknij, aby otworzyć w przeglądarce)', { alt }) : alt ? tr('Obraz: {alt}', { alt }) : tr('Obraz');
    image.className = 'dash-image-blocked';
    // Alone in its paragraph it takes the place of a picture; among words it stays in the line.
    if (image.parentElement?.tagName === 'P' && image.parentElement.childNodes.length === 1) image.classList.add('dash-image-blocked--alone');
    image.innerHTML = IMAGE_ICON;
    image.append(label);
  });
  return { html: root.innerHTML, charts };
}
