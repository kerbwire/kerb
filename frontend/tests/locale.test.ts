import { expect, test } from 'bun:test';
import { chooseLanguage, localize } from '../src/locale';

test('a valid language link overrides the saved preference', () => {
  expect(chooseLanguage('?ticker=NVDA&lang=zh-CN', 'en')).toBe('zh-CN');
  expect(chooseLanguage('?lang=en', 'zh-CN')).toBe('en');
  expect(chooseLanguage('?lang=unknown', 'zh-CN')).toBe('zh-CN');
  expect(chooseLanguage('', 'invalid')).toBe('en');
  expect(chooseLanguage('')).toBe('en');
});
test('language changes presentation labels and preserves identifiers', () => {
  expect(localize('Watchlist', 'zh-CN')).toBe('自选');
  expect(localize('Sort watchlist', 'zh-CN')).toBe('自选排序');
  expect(localize('Compare', 'en')).toBe('Compare');
  for (const value of ['AAPL', 'NVDA', '$1,000.01', '0x1234', 'toString', 'USDG']) {
    expect(localize(value, 'zh-CN')).toBe(value);
  }
});
