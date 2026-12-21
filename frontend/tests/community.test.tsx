import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { Navbar, Footer } from '../src/components/shared';
import { ConsoleFooter } from '../src/dashboard/ConsoleFrame';

const destinations = [
  ['GitHub', 'https://github.com/kerbwire/kerb'],
  ['Telegram', 'https://t.me/kerbfi'],
  ['X', 'https://x.com/KerbRH'],
];

test('navigation, mobile menu and both footers point to the public Kerb accounts', () => {
  const nav = renderToStaticMarkup(<Navbar />);
  const footer = renderToStaticMarkup(<Footer />);
  const consoleFooter = renderToStaticMarkup(<ConsoleFooter page="/watchlist" />);
  for (const [markup, count] of [[nav, 2], [footer, 1], [consoleFooter, 1]] as const) {
    const links = Array.from(markup.matchAll(/<a [^>]*target="_blank"[^>]*>/g), match => match[0]);
    expect(links.length).toBe(destinations.length * count);
    for (const [label, url] of destinations) {
      const found = links.filter(link => link.includes(`href="${url}"`));
      expect(found).toHaveLength(count);
      for (const link of found) {
        expect(link).toContain('rel="noopener noreferrer"');
        expect(link).toContain(`aria-label="Kerb on ${label}`);
      }
    }
    const github = Array.from(markup.matchAll(/href="(https:\/\/github\.com\/[^"]*)"/g), match => match[1]);
    expect(github).toEqual(Array(count).fill(destinations[0][1]));
  }
});

test('icons use root paths on deep links and include the fallback sizes', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  for (const file of ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png']) {
    expect(html).toContain(`href="/${file}"`);
    expect(html).not.toContain(`href="./${file}"`);
  }
  const icon = readFileSync(new URL('../public/favicon.ico', import.meta.url));
  expect(icon.readUInt16LE(2)).toBe(1);
  expect(icon.readUInt16LE(4)).toBe(3);
  expect([6, 22, 38].map(offset => [icon[offset], icon[offset + 1]])).toEqual([[16, 16], [32, 32], [48, 48]]);
  const apple = readFileSync(new URL('../public/apple-touch-icon.png', import.meta.url));
  expect([apple.readUInt32BE(16), apple.readUInt32BE(20)]).toEqual([180, 180]);
});
