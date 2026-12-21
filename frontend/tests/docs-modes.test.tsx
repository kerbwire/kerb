import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApiConfig } from '../../src/client';
import { DocsPage } from '../src/Docs';

const active = { mode: 'trade', routingEnabled: true, testerMode: false } as ApiConfig;
const paused = { ...active, routingEnabled: false };
const testers = { ...active, testerMode: true };
const data = { ...paused, mode: 'data' } as ApiConfig;
const pages = ['/docs', '/privacy', '/terms'];
const render = (path: string, config?: ApiConfig | null) =>
  renderToStaticMarkup(<DocsPage path={path} config={config} />);

function onSite(origin: string, config: ApiConfig | null) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    Object.defineProperty(globalThis, 'window', { value: { location: new URL(origin) }, configurable: true });
    return { guide: render('/docs', config), privacy: render('/privacy', config) };
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

test('integrated sites explain the two services and keep receipt recovery on the current host', () => {
  for (const origin of ['https://kerbfi.com', 'https://www.kerbfi.com']) {
    for (const config of [active, paused]) {
      const { guide, privacy } = onSite(origin, config);
      expect(guide).toContain('GET /v1/reference-catalog');
      expect(guide).toContain('These prices are for comparison only.');
      expect(guide).toContain('same browser and on the same hostname');
      expect(guide).toContain('original trade reference for its status and any signed receipt');
      expect(guide).toContain('href="/dashboard/receipts"');
      expect(privacy).toContain('Each hostname has separate local storage.');
      expect(privacy).toContain('trade.kerbfi.com');
      expect(guide + privacy).not.toMatch(/href="https:\/\/trade\.kerbfi\.com|you are eligible|Choose release record/i);
    }
    for (const config of [null, data]) expect(onSite(origin, config).guide).not.toContain('trade.kerbfi.com');
    const fallback = onSite(origin, { ...data, customerTrading: true }).guide;
    expect(fallback).toContain('keep the original trade reference');
    expect(fallback).not.toContain('Check access');
  }
  expect(onSite('https://trade.kerbfi.com', active).guide).not.toContain('GET /v1/reference-catalog');
});

test('the comparison guide keeps the additional catalog, local references and comparison release check', () => {
  for (const config of [undefined, data, { ...data, routingEnabled: true }]) {
    for (const path of pages) expect(render(path, config)).toContain('The public dashboard is view only.');
    const guide = render('/docs', config);
    expect(guide).toContain('GET /v1/reference-catalog');
    expect(guide).toContain('Choose release record');
    expect(guide).toContain('View saved references');
    expect(guide).not.toContain('Your wallet signs and sends');
  }
});

test('trade mode explains wallet control and conditional access without promising execution', () => {
  for (const path of pages) {
    const html = render(path, active);
    expect(html).toContain('Trading depends on your region, wallet and the selected route.');
    expect(html).not.toMatch(/public dashboard|you are eligible|trading is live|trading is enabled/i);
    expect(html).toContain('Check access');
    expect(html).toContain('Eligibility required');
    if (path !== '/privacy') {
      expect(html).toContain('You control your wallet.');
      expect(html).toContain('wallet-signed declaration');
      expect(html).toContain('not a US person');
      expect(html).toContain('Your wallet signs and sends');
    }
  }
  const guide = render('/docs', active);
  expect(guide).toContain('An approval alone does not send a swap.');
  expect(guide).toContain('Kerb fee in USDG');
  expect(guide).toContain('Agents cannot sign or send.');
});

test('a missing, paused or tester configuration never describes public trade preparation as available', () => {
  for (const config of [null, paused, testers, { mode: 'trade', routingEnabled: true } as ApiConfig]) {
    for (const path of pages) {
      const html = render(path, config);
      expect(html).toContain(config ? 'Public trade preparation is unavailable here.' : 'Trading status is unavailable.');
      expect(html).not.toMatch(/Your wallet signs and sends|Subject to eligibility|The public dashboard is view only|Check access|Eligibility required/);
    }
  }
});

test('previous trade recovery stays separate from new routes and the comparison-only verifier', () => {
  for (const config of [active, paused, testers]) {
    const guide = render('/docs#contact', config);
    expect(guide).toContain('href="/dashboard/receipts"');
    expect(guide).toContain('original swap hash');
    expect(guide).toContain('Reporting a hash does not send another transaction.');
    expect(guide).not.toMatch(/reference-catalog|Choose release record|Reference only|Verify release/);
    const privacy = render('/privacy', config);
    expect(privacy).toContain('wallet address');
    expect(privacy).toContain('a hash of the declaration signature');
    expect(privacy).toContain('does not erase server records');
  }
});
