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
  expect(hero).toContain('Compare Stock Tokens by price per share.');
  expect(hero).not.toContain('gold and credit across chains');
  expect(html).toContain('Gold and credit rely on external venues, which can be temporarily unavailable.');
  expect(html.includes('Trading is disabled on the public dashboard.')).toBe(true);
  expect(html.includes('Public trading is disabled')).toBe(true);
  expect(html.includes('track your trades')).toBe(false);
  expect(html).toContain('Why might a quote be unavailable?');
  expect(html).not.toContain('Check the message next to the trade.');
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

test('help and policy pages distinguish saved data from approved trading deployments', () => {
  for (const path of ['/terms', '/privacy', '/docs']) {
    const html = renderToStaticMarkup(<DocsPage path={path} />);
    expect(html).toContain('The public dashboard is view only.');
  }
  const guide = renderToStaticMarkup(<DocsPage path="/docs" />);
  expect(guide).toContain('id="verify"');
  expect(guide).toContain('Choose release record');
  expect(guide).toContain('Your file stays in this browser.');
  expect(guide).toContain('The public dashboard can only show references saved in this browser.');
});

test('public metadata and footer describe quote comparison without promising execution', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const footer = renderToStaticMarkup(<Footer />);
  expect(html).toContain('view only');
  expect(html).toContain('Stock Tokens');
  expect(html).not.toContain('gold and credit across issuers');
  expect(homeMarkup().split('</form>')[1]).toContain('Kerb is independent of Robinhood Markets, Inc.');
  expect(footer).toContain('No affiliation or endorsement is implied.');
  expect(footer).toContain('View only');
  expect(html + footer).not.toMatch(/you sign\.|wallet-signed routing|built around your signature/i);
});
