import { expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { ApiConfig } from '../../src/client';
import { Home } from '../src/Home';
import { ConsoleHeader } from '../src/dashboard/ConsoleFrame';
import { accessMode, tradingLink } from '../src/components/accessMode';

const data = { mode: 'data', routingEnabled: false, testerMode: false, chainId: 4663 } as ApiConfig;
const trade = { ...data, mode: 'trade', routingEnabled: true } as ApiConfig;
const address = 'https://trade.kerbfi.com/dashboard/compare';
function onSite(config: ApiConfig | null, origin: string) {
  const originals = ['window', 'document'].map(key => Object.getOwnPropertyDescriptor(globalThis, key));
  try {
    Object.defineProperty(globalThis, 'window', { value: Object.assign(new EventTarget(), { location: new URL('/?wallet=private&amount=123#secret', origin) }), configurable: true });
    Object.defineProperty(globalThis, 'document', { value: Object.assign(new EventTarget(), { hidden: true }), configurable: true });
    return {
      landing: render(<Home config={config}/>),
      dashboard: render(<ConsoleHeader page="" config={config}>Wallet</ConsoleHeader>),
    };
  } finally {
    ['window', 'document'].forEach((key, i) => {
      const original = originals[i];
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
}

test('only a comparison-site config on an official HTTPS host links to a separate access check', () => {
  for (const origin of ['https://kerbfi.com', 'https://www.kerbfi.com']) {
    expect(tradingLink(data, origin)).toBe(address);
    const { landing, dashboard } = onSite(data, origin);
    expect(landing).toContain('The public dashboard is view only.');
    expect(dashboard).toContain('View only');
    for (const html of [landing, dashboard]) {
      const link = html.match(/<a class="kerb-access-link".*?<\/a>/)?.[0];
      expect(link).toContain('href="' + address + '"');
      expect(link).toContain('noreferrer');
      expect(link).toContain('Check trading access');
      expect(link).not.toMatch(/wallet=|amount=|private|secret|returnUrl|\?/);
    }
  }
});

test('an unrelated origin or an inconsistent config never points users to production trading', () => {
  for (const origin of ['http://kerbfi.com','https://kerbfi.com.example.com','https://trade.kerbfi.com','https://localhost','https://kerbfi.com:4321'])
    expect(tradingLink(data, origin)).toBeNull();
  for (const config of [undefined, null, {...data, chainId: 1}, {...data, testerMode: true}, {...data, routingEnabled: true}])
    expect(tradingLink(config, 'https://kerbfi.com')).toBeNull();
});

test('trade mode uses a local comparison link and explains eligibility without claiming access', () => {
  expect(accessMode(trade)).toBe('routed');
  const { landing, dashboard } = onSite(trade, 'https://trade.kerbfi.com');
  expect(landing).toContain('Trading on Robinhood Chain depends on your region.');
  expect(landing).toContain('Check trading access');
  expect(landing).toContain('href="/dashboard/compare"');
  expect(landing).not.toMatch(/public trading is disabled|view only|trading is live|you are eligible|https:\/\/trade\.kerbfi\.com/i);
  expect(dashboard).toContain('Wallet');
  expect(dashboard).not.toContain('kerb-access-link');
});

test('a paused, missing or tester configuration never advertises active public trading', () => {
  for (const config of [null, {...trade, routingEnabled: false}, {...trade, testerMode: true}]) {
    const { landing, dashboard } = onSite(config, 'https://trade.kerbfi.com');
    expect(landing).not.toMatch(/Eligibility required|Check trading access|Check access|Only your wallet can sign/);
    expect(landing).toContain(config ? 'Public trading is unavailable' : 'Trading status unavailable');
    expect(dashboard).not.toContain('kerb-access-link');
  }
});

test('the hero shows the complete configured address after search, including its copy target', () => {
  const tokenCa = '0x' + '1234'.repeat(10);
  for (const config of [trade, data]) {
    const hero = (value: ApiConfig) => onSite(value, 'https://kerbfi.com').landing
      .split('<section class="hero"')[1].split('</section>')[0];
    expect(hero(config)).not.toContain('kerb-ca-pill');
    const result = hero({ ...config, tokenCa }).split('</form>')[1];
    expect(result).toContain('kerb-ca-pill--hero');
    expect(result).toContain(`data-ca="${tokenCa}"`);
    expect(result).toContain(`<code class="kerb-ca-value">${tokenCa}</code>`);
  }
});
