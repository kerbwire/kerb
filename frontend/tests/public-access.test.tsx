import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { Home } from '../src/Home';
import { DocsPage } from '../src/Docs';
import { Footer } from '../src/components/shared';

function homeMarkup() {
  // Roadmap reads document.hidden during rendering. No DOM effects run on the server.
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  if (!original) Object.defineProperty(globalThis, 'document', { value: { hidden: true }, configurable: true });
  try {
    return renderToStaticMarkup(<Home />);
  } finally {
    if (!original) Reflect.deleteProperty(globalThis, 'document');
  }
}

test('the public hero states access before search, and the closing copy stays actionable', () => {
  const html = homeMarkup();
  const hero = html.split('<form')[0];
  expect(hero.includes('The public dashboard is view only.')).toBe(true);
  expect(hero.includes('You sign.')).toBe(false);
  expect(html.includes('Trading is disabled on the public dashboard.')).toBe(true);
  expect(html.includes('Public trading is disabled')).toBe(true);
  expect(html.includes('track your trades')).toBe(false);
  expect(html.includes('Open dashboard')).toBe(true);
});

test('the guide explains public limits before describing separate trading deployments', () => {
  const html = renderToStaticMarkup(<DocsPage path="/docs" />);
  expect(html.split('id="resolve"')[0].includes('The public dashboard is view only.')).toBe(true);
  expect(html.includes('Disabled on the public dashboard')).toBe(true);
  expect(html.includes('Connect your wallet to check trading access.')).toBe(false);
  expect(html.includes('kerb_prepare_review')).toBe(true);
  expect(html.includes('Agents cannot sign or send.')).toBe(true);
});

test('public metadata and footer describe quote comparison without promising execution', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const footer = renderToStaticMarkup(<Footer />);
  expect(html).toContain('view only');
  expect(footer).toContain('View only');
  expect(html + footer).not.toMatch(/you sign\.|wallet-signed routing|built around your signature/i);
});
