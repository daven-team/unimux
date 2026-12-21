// The few texts primitives show on their own (a clear button's name, a dialog's cancel button). Primitives do not import
// the renderer's i18n (it pulls the store and the per-language chunks of the app build, which tests and the gallery do
// not have): they follow the document language instead, which App and DetachedApp set to the shown language once its
// texts are loaded. Polish when the document has no supported language.
import { useSyncExternalStore } from 'react';
import { translate, type MessageKey, type MessageParams } from '../../../shared/i18n';
import { isLanguage, type Language } from '../../../shared/languages';

/** The language the primitives speak: the document's `lang`, or Polish. */
export function uiLanguage(): Language {
  const lang = typeof document === 'undefined' ? '' : document.documentElement.lang;
  return isLanguage(lang) ? lang : 'pl';
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
  return () => observer.disconnect();
}

/** `tr` for primitives: translates into the document language and re-renders when it changes. */
export function useUiText(): (key: MessageKey, params?: MessageParams) => string {
  const language = useSyncExternalStore(subscribe, uiLanguage, uiLanguage);
  return (key, params) => translate(language, key, params);
}
