import React from 'react';
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup as render } from 'react-dom/server';
import type { ApiConfig, Asset, Board } from '../../src/client';
import { parseReview } from '../../src/markets/review';
import {
  BASKET_DEFAULT_AMOUNT,
  BASKET_MAX_AMOUNT,
  BASKET_MAX_LEGS,
  BASKET_MIN_AMOUNT,
  BASKET_PRESETS,
  BASKET_QUEUE_STORAGE_KEY,
  basketPath,
  clearBasketQueue,
  createBasketQueue,
  encodeBasketQuery,
  equalizeLegs,
  parseBasketQuery,
  presetToDraft,
  readBasketQueue,
  routeBasket,
  sanitizeBasketName,
  saveBasketQueue,
  syncQueueIndexForUrl,
} from '../src/dashboard/basketsModel';
import { BasketQueueBar, Baskets } from '../src/dashboard/Baskets';

const addr = (hexByte: string) =>
  `0x${hexByte.repeat(20)}` as `0x${string}`;

const makeAsset = (
  ticker: string,
  name: string,
  byteRh: string,
  byteOndo?: string,
): Asset => ({
  ticker,
  name,
  isin: `US0000000${ticker.slice(0, 2)}1`,
  listings: [
    {
      listingId: `robinhood:${ticker}`,
      issuer: 'robinhood',
      symbol: ticker,
      address: addr(byteRh),
      decimals: 18,
      conversion: 'erc8056_ui_multiplier',
      verified: true,
    },
    ...(byteOndo
      ? [
          {
            listingId: `ondo:${ticker}on`,
            issuer: 'ondo' as const,
            symbol: `${ticker}on`,
            address: addr(byteOndo),
            decimals: 18,
            conversion: 'ondo_svalue' as const,
            verified: true,
          },
        ]
      : []),
  ],
});

const SAMPLE_ASSETS: Asset[] = [
  makeAsset('NVDA', 'NVIDIA', 'a1', 'b1'),
  makeAsset('AAPL', 'Apple', 'a2', 'b2'),
  makeAsset('MSFT', 'Microsoft', 'a3'),
  makeAsset('META', 'Meta Platforms', 'a4', 'b4'),
  makeAsset('GOOGL', 'Alphabet Class A', 'a5', 'b5'),
  makeAsset('AMZN', 'Amazon', 'a6'),
  makeAsset('TSLA', 'Tesla', 'a7', 'b7'),
  makeAsset('SPY', 'SPDR S&P 500 ETF Trust', 'a8', 'b8'),
  makeAsset('QQQ', 'Invesco QQQ', 'a9', 'b9'),
  makeAsset('MSTR', 'Strategy Inc.', 'aa', 'ba'),
  makeAsset('COIN', 'Coinbase', 'ab'),
  makeAsset('CRCL', 'Circle Internet Group', 'ac', 'bc'),
  makeAsset('PLTR', 'Palantir Technologies', 'ad'),
  makeAsset('GME', 'GameStop', 'ae', 'be'),
  makeAsset('SPCX', 'Space Exploration Technologies', 'af', 'bf'),
];

const SAMPLE_BOARD: Board = {
  asOf: '2026-12-22T02:55:00.000Z',
  probeUsd: '1000',
  note: 'Live board',
  rows: [
    {
      ticker: 'NVDA',
      name: 'NVIDIA',
      reference: null,
      crossIssuerBuyGapBps: 101,
      error: null,
      listings: [
        {
          listingId: 'robinhood:NVDA',
          symbol: 'NVDA',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '100.00',
          sellPerShare: '99.50',
          spreadBps: 50,
          buyVsRefBps: 10,
          sellVsRefBps: -40,
          flags: [],
          unavailable: null,
        },
        {
          listingId: 'ondo:NVDAon',
          symbol: 'NVDAon',
          issuer: 'ondo',
          sharesPerToken: '1',
          buyPerShare: '99.00',
          sellPerShare: '98.50',
          spreadBps: 50,
          buyVsRefBps: -90,
          sellVsRefBps: -140,
          flags: [],
          unavailable: null,
        },
      ],
    },
    {
      ticker: 'AAPL',
      name: 'Apple',
      reference: null,
      crossIssuerBuyGapBps: 50,
      error: null,
      listings: [
        {
          listingId: 'robinhood:AAPL',
          symbol: 'AAPL',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '200.00',
          sellPerShare: '199.00',
          spreadBps: 50,
          buyVsRefBps: 0,
          sellVsRefBps: -50,
          flags: [],
          unavailable: null,
        },
        {
          listingId: 'ondo:AAPLon',
          symbol: 'AAPLon',
          issuer: 'ondo',
          sharesPerToken: '1',
          buyPerShare: '202.00',
          sellPerShare: '201.00',
          spreadBps: 50,
          buyVsRefBps: 100,
          sellVsRefBps: 50,
          flags: [],
          unavailable: null,
        },
      ],
    },
    {
      ticker: 'MSFT',
      name: 'Microsoft',
      reference: null,
      crossIssuerBuyGapBps: null,
      error: null,
      listings: [
        {
          listingId: 'robinhood:MSFT',
          symbol: 'MSFT',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '420.00',
          sellPerShare: '419.00',
          spreadBps: 24,
          buyVsRefBps: 5,
          sellVsRefBps: -19,
          flags: [],
          unavailable: null,
        },
      ],
    },
    {
      ticker: 'META',
      name: 'Meta Platforms',
      reference: null,
      crossIssuerBuyGapBps: null,
      error: null,
      listings: [
        {
          listingId: 'robinhood:META',
          symbol: 'META',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '500.00',
          sellPerShare: '498.00',
          spreadBps: 40,
          buyVsRefBps: 10,
          sellVsRefBps: -30,
          flags: [],
          unavailable: null,
        },
        {
          listingId: 'ondo:METAon',
          symbol: 'METAon',
          issuer: 'ondo',
          sharesPerToken: '1',
          buyPerShare: '450.00',
          sellPerShare: '449.00',
          spreadBps: 22,
          buyVsRefBps: -100,
          sellVsRefBps: -120,
          flags: [],
          unavailable: 'Token paused',
        },
      ],
    },
    {
      ticker: 'GOOGL',
      name: 'Alphabet Class A',
      reference: null,
      crossIssuerBuyGapBps: 0,
      error: null,
      listings: [
        {
          listingId: 'robinhood:GOOGL',
          symbol: 'GOOGL',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '180.00',
          sellPerShare: '179.50',
          spreadBps: 28,
          buyVsRefBps: 0,
          sellVsRefBps: -28,
          flags: [],
          unavailable: null,
        },
        {
          listingId: 'ondo:GOOGLon',
          symbol: 'GOOGLon',
          issuer: 'ondo',
          sharesPerToken: '1',
          buyPerShare: '180.00',
          sellPerShare: '179.50',
          spreadBps: 28,
          buyVsRefBps: 0,
          sellVsRefBps: -28,
          flags: [],
          unavailable: null,
        },
      ],
    },
    {
      ticker: 'AMZN',
      name: 'Amazon',
      reference: null,
      crossIssuerBuyGapBps: null,
      error: null,
      listings: [
        {
          listingId: 'robinhood:AMZN',
          symbol: 'AMZN',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '210.00',
          sellPerShare: '209.00',
          spreadBps: 48,
          buyVsRefBps: 5,
          sellVsRefBps: -43,
          flags: [],
          unavailable: null,
        },
      ],
    },
    {
      ticker: 'TSLA',
      name: 'Tesla',
      reference: null,
      crossIssuerBuyGapBps: 80,
      error: null,
      listings: [
        {
          listingId: 'robinhood:TSLA',
          symbol: 'TSLA',
          issuer: 'robinhood',
          sharesPerToken: '1',
          buyPerShare: '250.00',
          sellPerShare: '249.00',
          spreadBps: 40,
          buyVsRefBps: 20,
          sellVsRefBps: -20,
          flags: [],
          unavailable: null,
        },
        {
          listingId: 'ondo:TSLAon',
          symbol: 'TSLAon',
          issuer: 'ondo',
          sharesPerToken: '1',
          buyPerShare: '252.00',
          sellPerShare: '251.00',
          spreadBps: 40,
          buyVsRefBps: 100,
          sellVsRefBps: 60,
          flags: [],
          unavailable: null,
        },
      ],
    },
  ],
};

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('curated presets and URL encoding/parsing', () => {
  test('defines all 4 curated presets using Kerb Robinhood Chain tickers', () => {
    const byId = new Map(BASKET_PRESETS.map((p) => [p.id, p]));
    expect(byId.get('mag7')?.legs.map((l) => l.ticker)).toEqual([
      'NVDA', 'AAPL', 'MSFT', 'META', 'GOOGL', 'AMZN', 'TSLA',
    ]);
    expect(byId.get('ai')?.legs.map((l) => l.ticker)).toEqual([
      'NVDA', 'MSFT', 'META', 'GOOGL', 'PLTR', 'AMZN',
    ]);
    expect(byId.get('beta')?.legs.map((l) => l.ticker)).toEqual([
      'MSTR', 'COIN', 'TSLA', 'CRCL', 'PLTR', 'GME',
    ]);
    expect(byId.get('core')?.legs.map((l) => l.ticker)).toEqual([
      'SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA',
    ]);

    const enabled = new Set(SAMPLE_ASSETS.map((a) => a.ticker));
    for (const preset of BASKET_PRESETS) {
      for (const leg of preset.legs) {
        expect(enabled.has(leg.ticker)).toBe(true);
        expect(Number.isInteger(leg.weight)).toBe(true);
        expect(leg.weight).toBeGreaterThanOrEqual(1);
        expect(leg.weight).toBeLessThanOrEqual(100);
      }
    }
  });

  test('round-trips preset and custom share URLs cleanly', () => {
    const presetDraft = parseBasketQuery('?preset=mag7&amount=2500');
    expect(presetDraft.preset).toBe('mag7');
    expect(presetDraft.amount).toBe(2500);
    expect(encodeBasketQuery(presetDraft)).toBe('?preset=mag7&amount=2500');

    const customDraft = parseBasketQuery(
      '/dashboard/baskets?name=Custom+Basket&amount=1000&legs=NVDA:40,TSLA:35,AAPL:25',
    );
    expect(customDraft.preset).toBeNull();
    expect(customDraft.name).toBe('Custom Basket');
    expect(customDraft.amount).toBe(1000);
    expect(customDraft.legs).toEqual([
      { ticker: 'NVDA', weight: 40 },
      { ticker: 'TSLA', weight: 35 },
      { ticker: 'AAPL', weight: 25 },
    ]);
    expect(encodeBasketQuery(customDraft)).toBe(
      '?name=Custom+Basket&amount=1000&legs=NVDA:40,TSLA:35,AAPL:25',
    );
    expect(basketPath(customDraft)).toBe(
      '/dashboard/baskets?name=Custom+Basket&amount=1000&legs=NVDA:40,TSLA:35,AAPL:25',
    );
  });

  test('strictly sanitizes malformed queries, weights, budgets, leg limits, and names', () => {
    expect(parseBasketQuery('?preset=mag7&amount=3').amount).toBe(BASKET_MIN_AMOUNT);
    expect(parseBasketQuery('?preset=mag7&amount=999999').amount).toBe(BASKET_MAX_AMOUNT);
    expect(parseBasketQuery('?preset=mag7&amount=NaN').amount).toBe(BASKET_DEFAULT_AMOUNT);
    expect(parseBasketQuery('?preset=mag7&amount=-250').amount).toBe(BASKET_DEFAULT_AMOUNT);
    expect(parseBasketQuery('?preset=mag7&amount=Infinity').amount).toBe(BASKET_DEFAULT_AMOUNT);

    const dirty = parseBasketQuery(
      '?name=%3Cscript%3Ealert(1)%3C/script%3E++%00My+Tech&amount=1500&legs=nvda:40,NVDA:20,bad!tick:10,TSLA:0,AAPL:-5,MSFT:12.5,META:250,GOOGL:abc',
      SAMPLE_ASSETS.map((a) => a.ticker),
    );
    expect(dirty.name).toBe('scriptalert(1)/script My Tech');
    expect(dirty.legs).toEqual([
      { ticker: 'NVDA', weight: 40 },
      { ticker: 'META', weight: 100 },
    ]);

    const tooMany = Array.from({ length: 15 }, (_, i) => `${SAMPLE_ASSETS[i].ticker}:10`).join(',');
    const capped = parseBasketQuery(`?legs=${tooMany}&amount=1200`);
    expect(capped.legs).toHaveLength(BASKET_MAX_LEGS);

    const allBad = parseBasketQuery('?legs=INVALID:0,NOPE:abc&amount=500');
    expect(allBad.preset).toBe('mag7');
    expect(allBad.amount).toBe(500);

    expect(sanitizeBasketName('   ')).toBe('Custom Basket');
    expect(sanitizeBasketName('A'.repeat(80)).length).toBe(48);
    expect(equalizeLegs(['nvda', 'NVDA', 'aapl', 'bad!'])).toEqual([
      { ticker: 'NVDA', weight: 50 },
      { ticker: 'AAPL', weight: 50 },
    ]);
  });
});

describe('live auto-routing and review URL verification', () => {
  test('routes every leg to the cheapest available issuer and emits valid parseReview URLs', () => {
    const draft = presetToDraft('mag7', 2500);
    const routed = routeBasket(draft, SAMPLE_ASSETS, SAMPLE_BOARD);

    expect(routed.totalBudget).toBe(2500);
    expect(routed.routedCount).toBe(7);
    expect(routed.comparedCount).toBe(4); // NVDA, AAPL, GOOGL, TSLA have 2 available issuers (META's Ondo is unavailable)
    expect(routed.issuersUsed).toEqual(['robinhood', 'ondo']);

    // Every Mag 7 leg on $2,500 is exactly $357.14
    for (const leg of routed.legs) {
      expect(leg.usdAmount).toBe(357.14);
      expect(leg.reviewHref).not.toBeNull();
      const parsed = parseReview(leg.reviewHref!);
      expect(parsed).not.toBeNull();
      expect(parsed).not.toBe('invalid');
      if (parsed && parsed !== 'invalid') {
        expect(parsed.ticker).toBe(leg.ticker);
        expect(parsed.side).toBe('buy');
        expect(parsed.amount).toBe('357.14');
        expect(parsed.issuer).toBe(leg.best!.issuer);
        expect(parsed.token.toLowerCase()).toBe(leg.best!.token.toLowerCase());
      }
    }

    // NVDA: Ondo ($99) beats Robinhood ($100) -> 100 bps saved
    const nvda = routed.legs.find((l) => l.ticker === 'NVDA')!;
    expect(nvda.best?.issuer).toBe('ondo');
    expect(nvda.worst?.issuer).toBe('robinhood');
    expect(nvda.savingsBps).toBe(100);
    expect(nvda.savingsUsd).toBeCloseTo(3.5714, 4);
    expect(nvda.estimatedShares).toBeCloseTo(357.14 / 99, 6);

    // META: Ondo listing is marked unavailable -> must skip it and pick Robinhood ($500), single issuer
    const meta = routed.legs.find((l) => l.ticker === 'META')!;
    expect(meta.best?.issuer).toBe('robinhood');
    expect(meta.worst).toBeNull();
    expect(meta.issuerCount).toBe(1);
    expect(meta.savingsBps).toBe(0);
    expect(meta.savingsUsd).toBe(0);

    // MSFT: single issuer on Robinhood
    const msft = routed.legs.find((l) => l.ticker === 'MSFT')!;
    expect(msft.best?.issuer).toBe('robinhood');
    expect(msft.worst).toBeNull();
    expect(msft.savingsUsd).toBe(0);

    // GOOGL: tied at $180 -> deterministic tie-break to Robinhood, 0 savings
    const googl = routed.legs.find((l) => l.ticker === 'GOOGL')!;
    expect(googl.best?.issuer).toBe('robinhood');
    expect(googl.worst?.issuer).toBe('ondo');
    expect(googl.savingsBps).toBe(0);
    expect(googl.savingsUsd).toBe(0);

    expect(routed.totalSavingsUsd).toBeGreaterThan(0);
    expect(routed.weightedSavingsBps).toBeGreaterThan(0);
  });

  test('handles null board, errored rows, and trade limit flags safely', () => {
    const draft = parseBasketQuery('?name=Big+Tech&amount=20000&legs=NVDA:60,AAPL:40');
    const unloaded = routeBasket(draft, SAMPLE_ASSETS, null, { maxTradeUsd: 5000 });
    expect(unloaded.routedCount).toBe(0);
    expect(unloaded.firstReviewHref).toBeNull();
    expect(unloaded.hasLimitWarning).toBe(true);
    expect(unloaded.legs[0].exceedsMaxTradeUsd).toBe(true);
    expect(unloaded.legs[0].reviewHref).toBeNull();

    const erroredBoard: Board = {
      ...SAMPLE_BOARD,
      rows: [
        {
          ticker: 'NVDA',
          name: 'NVIDIA',
          reference: null,
          listings: [],
          crossIssuerBuyGapBps: null,
          error: 'Quote temporarily unavailable',
        },
      ],
    };
    const partial = routeBasket(draft, SAMPLE_ASSETS, erroredBoard);
    expect(partial.routedCount).toBe(0);
    expect(partial.legs[0].unavailableReason).toBe('Quote temporarily unavailable');
    expect(partial.legs[0].reviewHref).toBeNull();
  });
});

describe('sessionStorage basket queue persistence', () => {
  test('saves, reads, syncs, and clears queue safely while rejecting tampered entries', () => {
    const routed = routeBasket(presetToDraft('mag7', 2500), SAMPLE_ASSETS, SAMPLE_BOARD);
    const queue = createBasketQueue(routed, 'AAPL');
    expect(queue).not.toBeNull();
    expect(queue!.activeIndex).toBe(1);
    expect(queue!.basketName).toBe('Mag 7');
    expect(queue!.items).toHaveLength(7);

    const storage = createMemoryStorage();
    expect(saveBasketQueue(queue!, storage)).toBe(true);
    const loaded = readBasketQueue(storage);
    expect(loaded).toEqual(queue);

    // Syncing with MSFT compare review URL advances index to 2
    const msftHref = loaded!.items[2].reviewHref;
    expect(syncQueueIndexForUrl(loaded!, msftHref)).toBe(2);

    expect(clearBasketQueue(storage)).toBe(true);
    expect(readBasketQueue(storage)).toBeNull();

    // Tampered reviewHref (extra param or javascript:) must be rejected
    storage.setItem(
      BASKET_QUEUE_STORAGE_KEY,
      JSON.stringify({
        ...queue!,
        items: [{ ...queue!.items[0], reviewHref: `${queue!.items[0].reviewHref}&evil=1` }],
      }),
    );
    expect(readBasketQueue(storage)).toBeNull();

    storage.setItem(
      BASKET_QUEUE_STORAGE_KEY,
      JSON.stringify({
        ...queue!,
        returnHref: 'javascript:alert(1)',
      }),
    );
    expect(readBasketQueue(storage)).toBeNull();

    // Throwing storage (private browsing / restricted iframe) never throws
    const brokenStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
    };
    expect(saveBasketQueue(queue!, brokenStorage)).toBe(false);
    expect(readBasketQueue(brokenStorage)).toBeNull();
    expect(clearBasketQueue(brokenStorage)).toBe(false);
  });
});

describe('SSR rendering of Baskets and BasketQueueBar', () => {
  const tradeConfig = { mode: 'trade', maxTradeUsd: 5000 } as ApiConfig;

  test('renders Stock Baskets with live auto-routing, savings, valid review links, and non-custodial copy', () => {
    const html = render(
      <Baskets
        assets={SAMPLE_ASSETS}
        board={SAMPLE_BOARD}
        config={tradeConfig}
        url="/dashboard/baskets?preset=mag7&amount=2500"
      />,
    );

    expect(html).toContain('Stock Baskets');
    expect(html).toContain('Split one budget across multiple stocks');
    expect(html).toContain('Magnificent 7');
    expect(html).toContain('AI Infrastructure');
    expect(html).toContain('Crypto &amp; High-Beta');
    expect(html).toContain('Index Core');
    expect(html).toContain('Copy share link');
    expect(html).toContain('Total Budget');
    expect(html).toContain('$2,500');
    expect(html).toContain('7 / 7');
    expect(html).toContain('Robinhood &amp; Ondo GM');
    expect(html).toContain('Est. Savings vs Costliest Issuer');
    expect(html).toContain('Start Basket Review (1/7)');
    expect(html).toContain('Cheapest');
    expect(html).toContain('Single issuer');
    expect(html).toContain('$357.14');
    expect(html).toContain(
      'Non-custodial: each stock is reviewed and signed individually in your own wallet.',
    );

    // Every compare review href rendered in the HTML must pass strict parseReview validation
    const hrefMatches = [...html.matchAll(/href="(\/dashboard\/compare\?[^"]+)"/g)];
    expect(hrefMatches.length).toBeGreaterThanOrEqual(8); // Start CTA + 7 leg review links
    for (const match of hrefMatches) {
      const decoded = match[1].replaceAll('&amp;', '&');
      const parsed = parseReview(decoded);
      expect(parsed).not.toBeNull();
      expect(parsed).not.toBe('invalid');
    }
  });

  test('renders custom basket from query params and honest loading/unavailable states', () => {
    const customHtml = render(
      <Baskets
        assets={SAMPLE_ASSETS}
        board={SAMPLE_BOARD}
        url="/dashboard/baskets?name=Chip+Leaders&amount=2000&legs=NVDA:60,AAPL:40"
      />,
    );
    expect(customHtml).toContain('value="Chip Leaders"');
    expect(customHtml).toContain('$1,200.00');
    expect(customHtml).toContain('$800.00');
    expect(customHtml).toContain('Start Basket Review (1/2)');

    const loadingHtml = render(
      <Baskets assets={SAMPLE_ASSETS} board={null} boardLoading url="/dashboard/baskets?preset=core" />,
    );
    expect(loadingHtml).toContain('Loading live prices…');
    expect(loadingHtml).not.toContain('Start Basket Review');

    const offlineHtml = render(
      <Baskets
        assets={SAMPLE_ASSETS}
        board={null}
        boardLoading={false}
        boardError="Robinhood Chain prices unavailable."
        url="/dashboard/baskets?preset=core"
      />,
    );
    expect(offlineHtml).toContain('Live basket routing unavailable');
    expect(offlineHtml).toContain('Robinhood Chain prices unavailable.');
    expect(offlineHtml).not.toContain('Start Basket Review');
  });

  test('renders BasketQueueBar with step counter, next leg, valid review links, and final-leg state', () => {
    const routed = routeBasket(presetToDraft('mag7', 2500), SAMPLE_ASSETS, SAMPLE_BOARD);
    const step2Queue = createBasketQueue(routed, 1)!; // Step 2 (AAPL), Next is MSFT ($357.14)

    const html = render(<BasketQueueBar queue={step2Queue} url={step2Queue.items[1].reviewHref} />);
    expect(html).toContain('Step 2 of 7');
    expect(html).toContain('Mag 7');
    expect(html).toContain('Next: <strong>MSFT</strong> ($357.14)');
    expect(html).toContain('Previous');
    expect(html).toContain('Next leg');
    expect(html).toContain('Exit queue');

    // Verify both Previous and Next leg review URLs are strictly parseReview-valid
    const links = [...html.matchAll(/href="(\/dashboard\/compare\?[^"]+)"/g)];
    expect(links).toHaveLength(2);
    for (const link of links) {
      const parsed = parseReview(link[1].replaceAll('&amp;', '&'));
      expect(parsed).not.toBeNull();
      expect(parsed).not.toBe('invalid');
    }

    // Final leg state shows Finish basket and no broken Next leg link
    const finalQueue = createBasketQueue(routed, 6)!;
    const finalHtml = render(<BasketQueueBar queue={finalQueue} url={finalQueue.items[6].reviewHref} />);
    expect(finalHtml).toContain('Step 7 of 7');
    expect(finalHtml).toContain('Final leg: <strong>TSLA</strong> ($357.14)');
    expect(finalHtml).toContain('Finish basket');
    expect(finalHtml).not.toContain('Next leg');

    // Null queue renders nothing
    expect(render(<BasketQueueBar queue={null} />)).toBe('');
  });
});
