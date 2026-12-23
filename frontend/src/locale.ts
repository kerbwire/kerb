import { messages } from './zhCN';

type Language = 'en' | 'zh-CN';
const preference = 'kerb.language.v1';

export function chooseLanguage(search: string, saved?: string | null): Language {
  const requested = new URLSearchParams(search).get('lang');
  if (requested === 'zh-CN' || requested === 'en') return requested;
  return saved === 'zh-CN' ? saved : 'en';
}

function initialize(): Language {
  if (typeof window === 'undefined') return 'en';
  let saved: string | null = null;
  try { saved = window.localStorage.getItem(preference); } catch { /* storage is optional */ }
  const url = new URL(window.location.href);
  const selected = chooseLanguage(url.search, saved);
  if (url.searchParams.get('lang') === selected) {
    try {
      window.localStorage.setItem(preference, selected);
      // Keep navigation, signed links and comparison inputs independent of language.
      url.searchParams.delete('lang');
      window.history.replaceState(window.history.state, '', url);
    } catch { /* keep the explicit language on this page */ }
  }
  document.documentElement.lang = selected;
  return selected;
}

export const language = initialize();

export function localize(text: string, locale: Language = language): string {
  return locale === 'zh-CN' && Object.prototype.hasOwnProperty.call(messages, text)
    ? messages[text] : text;
}

export function switchLanguage() {
  const url = new URL(window.location.href);
  url.searchParams.set('lang', language === 'en' ? 'zh-CN' : 'en');
  window.location.assign(url.href);
}
