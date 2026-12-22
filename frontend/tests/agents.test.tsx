import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ApiConfig } from '../../src/client';
import { AgentsPage } from '../src/AgentsPage';
import {
  AGENT_PRESETS,
  DEFAULT_MCP_ENDPOINT,
  FALLBACK_TOOLS,
  SANDBOX_TICKERS,
  buildAgentConfigs,
  callMcpTool,
  extractStructuredContent,
  mcpEndpoint,
  normalizeAmountInput,
  normalizeListedTools,
  parseMcpResponse,
  pickTopRobinhoodIssuer,
  safeReviewPath,
  summarizeMcpResult,
} from '../src/agentsModel';

const dataConfig = { mode: 'data', routingEnabled: false, testerMode: false, chainId: 4663 } as ApiConfig;
const tradeConfig = { ...dataConfig, mode: 'trade', routingEnabled: true } as ApiConfig;

function withWindowOrigin<T>(origin: string, fn: () => T): T {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    Object.defineProperty(globalThis, 'window', {
      value: { location: new URL(origin) },
      configurable: true,
    });
    return fn();
  } finally {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

describe('agentsModel', () => {
  test('mcpEndpoint resolves origin cleanly and falls back to kerbfi.com', () => {
    expect(mcpEndpoint()).toBe(DEFAULT_MCP_ENDPOINT);
    expect(mcpEndpoint('')).toBe(DEFAULT_MCP_ENDPOINT);
    expect(mcpEndpoint('not-a-url')).toBe(DEFAULT_MCP_ENDPOINT);
    expect(mcpEndpoint('javascript:alert(1)')).toBe(DEFAULT_MCP_ENDPOINT);
    expect(mcpEndpoint('https://kerbfi.com/')).toBe('https://kerbfi.com/mcp');
    expect(mcpEndpoint('http://127.0.0.1:8787/agents')).toBe('http://127.0.0.1:8787/mcp');
    expect(withWindowOrigin('https://staging.kerbfi.com/agents', () => mcpEndpoint())).toBe(
      'https://staging.kerbfi.com/mcp',
    );
  });

  test('buildAgentConfigs returns all 5 zero-key snippets with valid JSON and no personal paths', () => {
    const endpoint = 'https://kerbfi.com/mcp';
    const configs = buildAgentConfigs(endpoint);
    expect(configs.map((c) => c.label)).toEqual([
      'Claude Code',
      'Claude Desktop',
      'Codex',
      'Cursor',
      'cURL',
    ]);

    const byId = new Map(configs.map((c) => [c.id, c]));
    expect(byId.get('claude-code')?.snippet).toBe('claude mcp add --transport http kerb https://kerbfi.com/mcp');
    expect(byId.get('codex')?.snippet).toBe('codex mcp add kerb --url https://kerbfi.com/mcp');

    const desktopJson = JSON.parse(byId.get('claude-desktop')!.snippet);
    expect(desktopJson).toEqual({ mcpServers: { kerb: { url: endpoint } } });
    const cursorJson = JSON.parse(byId.get('cursor')!.snippet);
    expect(cursorJson).toEqual({ mcpServers: { kerb: { url: endpoint } } });

    const curl = byId.get('curl')!.snippet;
    expect(curl).toContain(`curl -X POST ${endpoint}`);
    expect(curl).toContain("Content-Type: application/json");
    expect(curl).toContain("Accept: application/json, text/event-stream");
    expect(curl).toContain('"kerb_compare_markets"');

    for (const cfg of configs) {
      expect(cfg.snippet + cfg.note + cfg.fileHint).not.toMatch(/\/Users\/|\/home\/|C:\\Users/i);
    }
  });

  test('FALLBACK_TOOLS matches all 11 read-only MCP server tools and AGENT_PRESETS exposes 4 presets', () => {
    expect(FALLBACK_TOOLS.map((t) => t.name).sort()).toEqual([
      'kerb_best_price',
      'kerb_board',
      'kerb_compare_markets',
      'kerb_corporate_actions',
      'kerb_depth',
      'kerb_list_assets',
      'kerb_passport',
      'kerb_premium_history',
      'kerb_premium_stats',
      'kerb_prepare_review',
      'kerb_resolve_ticker',
    ]);
    for (const tool of FALLBACK_TOOLS) {
      expect(tool.readOnly).toBe(true);
      expect(tool.description.length).toBeGreaterThan(20);
    }

    expect(AGENT_PRESETS).toHaveLength(4);
    expect(AGENT_PRESETS[0]).toMatchObject({
      toolName: 'kerb_compare_markets',
      arguments: { ticker: 'NVDA', side: 'buy', amount: '1000' },
      chainReview: true,
    });
    expect(AGENT_PRESETS[1]).toMatchObject({ toolName: 'kerb_board', arguments: {} });
    expect(AGENT_PRESETS[2]).toMatchObject({ toolName: 'kerb_passport', arguments: { ticker: 'TSLA' } });
    expect(AGENT_PRESETS[3]).toMatchObject({
      toolName: 'kerb_compare_markets',
      arguments: { ticker: 'XAU', side: 'buy', amount: '5000' },
    });
  });

  test('parseMcpResponse parses both application/json and text/event-stream payloads', () => {
    const jsonEnvelope = parseMcpResponse(
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }),
      'application/json; charset=utf-8',
    );
    expect(jsonEnvelope.result).toEqual({ tools: [] });

    const sseBody = [
      'event: ping',
      'data: heartbeat',
      '',
      'event: message',
      'data: {"jsonrpc":"2.0","id":2,"result":{"structuredContent":{"ticker":"NVDA"}}}',
      '',
      'data: [DONE]',
    ].join('\n');
    const sseEnvelope = parseMcpResponse(sseBody, 'text/event-stream');
    expect(sseEnvelope.id).toBe(2);
    expect(sseEnvelope.result).toEqual({ structuredContent: { ticker: 'NVDA' } });

    expect(() => parseMcpResponse('', 'application/json')).toThrow();
    expect(() => parseMcpResponse('not json', 'application/json')).toThrow();
    expect(() => parseMcpResponse('event: message\ndata: [DONE]', 'text/event-stream')).toThrow();
  });

  test('callMcpTool sends proper headers and handles JSON, SSE, tool errors, and HTTP failures', async () => {
    let seenUrl = '';
    let seenInit: RequestInit | undefined;

    const okFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(
        'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"kerb_board"}]}}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }) as typeof fetch;

    const ok = await callMcpTool('https://kerbfi.com/mcp', 'tools/list', {}, undefined, okFetch);
    expect(ok.ok).toBe(true);
    expect(ok.error).toBeNull();
    expect(ok.latencyMs).toBeGreaterThanOrEqual(1);
    expect(seenUrl).toBe('https://kerbfi.com/mcp');
    expect(seenInit?.method).toBe('POST');
    expect(seenInit?.headers).toEqual({
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    });
    expect(JSON.parse(String(seenInit?.body))).toMatchObject({
      jsonrpc: '2.0',
      method: 'tools/list',
      params: {},
    });

    const toolErrFetch = (async () =>
      new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          result: { isError: true, content: [{ type: 'text', text: 'TICKER_NOT_ENABLED: ZZZZ' }] },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    const toolErr = await callMcpTool('https://kerbfi.com/mcp', 'kerb_passport', { ticker: 'ZZZZ' }, undefined, toolErrFetch);
    expect(toolErr.ok).toBe(false);
    expect(toolErr.error).toContain('TICKER_NOT_ENABLED');

    const rateLimitFetch = (async () =>
      new Response(
        JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Rate limited' } }),
        { status: 429, headers: { 'content-type': 'application/json' } },
      )) as typeof fetch;
    const rateLimited = await callMcpTool('https://kerbfi.com/mcp', 'tools/list', {}, undefined, rateLimitFetch);
    expect(rateLimited.ok).toBe(false);
    expect(rateLimited.error).toBe('Rate limited');
  });

  test('summarizeMcpResult formats compare_markets, prepare_review, board, passport, and fallback', () => {
    const compareData = {
      ticker: 'NVDA',
      side: 'buy',
      amount: '1000',
      unit: 'share',
      robinhoodChain: {
        reference: { mid: '140.00' },
        routes: [
          {
            rank: 1,
            issuer: 'robinhood',
            symbol: 'NVDA',
            expectedShares: '7.13',
            execPricePerShare: '140.25',
            premiumBps: 17.8,
          },
        ],
        refusals: [],
      },
      otherMarkets: {
        offers: [
          {
            network: 'Solana',
            source: 'Jupiter',
            issuer: 'xStocks',
            symbol: 'NVDAx',
            result: { output: '7.10', price: '140.84', gasUsd: null },
          },
          {
            network: 'Ethereum',
            source: 'KyberSwap',
            issuer: 'Ondo GM',
            symbol: 'NVDAon',
            result: { output: '7.16', price: '139.66', gasUsd: '2.15' },
          },
        ],
      },
    };
    const compareSummary = summarizeMcpResult('kerb_compare_markets', compareData);
    expect(compareSummary.headline).toContain('Ondo GM · NVDAon');
    expect(compareSummary.rows).toHaveLength(3);
    expect(compareSummary.rows[0].highlight).toBe(true);
    expect(compareSummary.rows[0].label).toBe('Ondo GM · NVDAon');
    expect(pickTopRobinhoodIssuer(compareData)).toBe('robinhood');

    const goldSummary = summarizeMcpResult('kerb_compare_markets', {
      ticker: 'XAU',
      side: 'buy',
      amount: '5000',
      unit: 'troy oz',
      robinhoodChain: null,
      otherMarkets: {
        offers: [
          { network: 'Ethereum', source: 'KyberSwap', issuer: 'Paxos Gold', symbol: 'PAXG', result: { output: '1.85', price: '2702.70', gasUsd: '3.2' } },
          { network: 'Ethereum', source: 'KyberSwap', issuer: 'Tether Gold', symbol: 'XAUt', result: { output: '1.86', price: '2688.17', gasUsd: '3.1' } },
        ],
      },
    });
    expect(goldSummary.rows[0].label).toBe('Tether Gold · XAUt');
    expect(goldSummary.rows[0].highlight).toBe(true);
    expect(pickTopRobinhoodIssuer({ robinhoodChain: null })).toBeNull();

    const reviewSummary = summarizeMcpResult('kerb_prepare_review', {
      ticker: 'NVDA',
      side: 'buy',
      amount: '1000',
      route: {
        issuer: 'robinhood',
        symbol: 'NVDA',
        routeLabel: 'USDG -> NVDA (v3 0.3%)',
        execPricePerShare: '140.25',
        expectedShares: '7.13',
        minShares: '7.09',
      },
      estimatedGas: { usd: '0.12' },
      kerbFeeUsd: '0',
      reviewPath: '/dashboard/compare?review=1&ticker=NVDA&side=buy&amount=1000&issuer=robinhood&token=0x1111111111111111111111111111111111111111',
    });
    expect(reviewSummary.reviewPath).toStartWith('/dashboard/compare?review=1');
    expect(safeReviewPath('https://evil.example/phish')).toBeUndefined();

    const boardSummary = summarizeMcpResult('kerb_board', {
      probeUsd: '100',
      rows: [
        {
          ticker: 'AAPL',
          name: 'Apple',
          crossIssuerBuyGapBps: 12.5,
          listings: [{ issuer: 'robinhood', buyPerShare: '225.10' }],
        },
        {
          ticker: 'TSLA',
          name: 'Tesla',
          crossIssuerBuyGapBps: 48.2,
          listings: [
            { issuer: 'robinhood', buyPerShare: '340.00' },
            { issuer: 'ondo', buyPerShare: '341.64' },
          ],
        },
      ],
    });
    expect(boardSummary.headline).toContain('2 live stocks');
    expect(boardSummary.rows[1].highlight).toBe(true);

    const passportSummary = summarizeMcpResult('kerb_passport', {
      ticker: 'TSLA',
      passports: [
        {
          listing: { issuer: 'robinhood', symbol: 'TSLA', verified: true },
          issuer: { name: 'Robinhood', rightsNote: 'Tokens are not direct shareholder equity.' },
          conversion: { sharesPerToken: '1', paused: false },
          controls: { issuer: 'robinhood', issuerStatus: 'ACTIVE', tradableNow: true },
          restrictedRegions: { countries: ['US', 'KP'] },
        },
        {
          listing: { issuer: 'ondo', symbol: 'TSLAon', verified: true },
          issuer: { name: 'Ondo GM', rightsNote: 'Subject to transfer compliance.' },
          conversion: { sharesPerToken: '1.004', paused: false },
          controls: {
            issuer: 'ondo',
            compliance: { address: '0x1111111111111111111111111111111111111111' },
            tokenPauseManager: { address: '0x2222222222222222222222222222222222222222' },
            sValuePaused: false,
          },
          restrictedRegions: { countries: ['US'] },
        },
      ],
    });
    expect(passportSummary.headline).toContain('TSLA Token Passport');
    expect(passportSummary.rows).toHaveLength(2);
    expect(passportSummary.rows[1].detail).toContain('Compliance contract active');
    expect(passportSummary.rows[1].detail).toContain('Pause manager active');

    const fallbackSummary = summarizeMcpResult('kerb_list_assets', { tickers: [{ ticker: 'NVDA' }] });
    expect(fallbackSummary.headline).toContain('kerb_list_assets');
    expect(fallbackSummary.rows[0].value).toBe('1');
  });

  test('helper parsers normalize amounts, structured content, and tools/list payloads', () => {
    expect(normalizeAmountInput('$1,000.50')).toBe('1000.50');
    expect(normalizeAmountInput('0')).toBeNull();
    expect(normalizeAmountInput('-50')).toBeNull();
    expect(normalizeAmountInput('abc')).toBeNull();

    expect(extractStructuredContent({ structuredContent: { ok: true } })).toEqual({ ok: true });
    expect(
      extractStructuredContent({ content: [{ type: 'text', text: '{"ticker":"AAPL"}' }] }),
    ).toEqual({ ticker: 'AAPL' });
    expect(extractStructuredContent(null)).toBeNull();

    const listed = normalizeListedTools({
      tools: [
        {
          name: 'kerb_board',
          title: 'Cross-issuer board',
          description:
            'Live board. Information only: not an offer, a solicitation or investment advice. Kerb does not execute trades.',
          annotations: { readOnlyHint: true },
        },
      ],
    });
    expect(listed).toHaveLength(1);
    expect(listed[0].description).toBe('Live board.');
    expect(listed[0].readOnly).toBe(true);
  });
});

describe('AgentsPage SSR', () => {
  test('renders hero, live sandbox, 5 setup tabs, and all 11 read-only tools cleanly', () => {
    for (const cfg of [undefined, null, dataConfig, tradeConfig]) {
      const html = renderToStaticMarkup(<AgentsPage config={cfg} />);
      expect(html).toContain('class="agents-page"');
      expect(html).toContain('KERB AGENTS · KEYLESS MCP');
      expect(html).toContain('Give your AI agent live stock prices.');
      expect(html).toContain('Keep your keys.');
      expect(html).toContain('https://kerbfi.com/mcp');
      expect(html).toContain('Live · Read-only');

      // 4 presets + all 10 tickers + CTA
      for (const preset of AGENT_PRESETS) {
        expect(html).toContain(preset.label.replace(/&/g, '&amp;'));
      }
      for (const ticker of SANDBOX_TICKERS) {
        expect(html).toContain(`value="${ticker}"`);
      }
      expect(html).toContain('Run Live MCP Query');

      // 3-step live execution trace
      expect(html).toContain('Tool Call Sent');
      expect(html).toContain('Live Market Result');
      expect(html).toContain('Human Handoff');
      expect(html).toContain('The agent finds the deal. Your wallet signs the trade.');

      // 5 setup tabs + default Claude Code command
      for (const tab of ['Claude Code', 'Claude Desktop', 'Codex', 'Cursor', 'cURL']) {
        expect(html).toContain(tab);
      }
      expect(html).toContain('claude mcp add --transport http kerb https://kerbfi.com/mcp');

      // All 11 read-only tools
      for (const tool of FALLBACK_TOOLS) {
        expect(html).toContain(tool.name);
      }
      expect(html).toContain('Read-only');

      // Zero personal paths or external image hosts
      expect(html).not.toMatch(/\/Users\/|\/home\/|https:\/\/(?!kerbfi\.com|trade\.kerbfi\.com|x\.com|t\.me|github\.com)/i);
    }
  });

  test('adapts the displayed MCP endpoint to the active browser origin', () => {
    const html = withWindowOrigin('https://preview.kerbfi.com/agents', () =>
      renderToStaticMarkup(<AgentsPage config={dataConfig} />),
    );
    expect(html).toContain('https://preview.kerbfi.com/mcp');
    expect(html).toContain('claude mcp add --transport http kerb https://preview.kerbfi.com/mcp');
  });
});
