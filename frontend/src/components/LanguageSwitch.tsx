import { language, switchLanguage } from '../locale';

export function LanguageSwitch() {
  const english = language === 'en';
  return <button type="button" className="language-switch" onClick={switchLanguage}
    lang={english ? 'zh-CN' : 'en'} aria-label={english ? '切换到简体中文' : 'Switch to English'}
    title={english ? '简体中文' : 'English'}>{english ? '中文' : 'EN'}</button>;
}
