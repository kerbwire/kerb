export type AgentClientId = 'claude-code' | 'claude-desktop' | 'codex' | 'cursor' | 'curl';

export interface AgentSetupConfig {
  id: AgentClientId;
  label: string;
  fileHint: string;
  note: string;
  language: 'bash' | 'json';
  snippet: string;
}

export interface AgentPreset {
  id: string;
  label: string;
  toolName: string;
  arguments: Record<string, unknown>;
  chainReview?: boolean;
  ticker?: string;
  side?: 'buy' | 'sell';
  amount?: string;
}

export interface McpToolDescriptor {
  name: string;
  title: string;
  description: string;
  category: 'Discovery' | 'Pricing' | 'Handoff' | 'Analytics' | 'Compliance';
  readOnly: boolean;
}

export interface McpJsonRpcEnvelope {
  jsonrpc?: string;
  id?: string | number | null;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface McpCallOutcome<T = unknown> {
  ok: boolean;
  latencyMs: number;
  result: T | null;
  error: string | null;
}

export interface McpSummaryRow {
  label: string;
  detail: string;
  value: string;
  highlight?: boolean;
}

export interface McpResultSummary {
  headline: string;
  subtitle?: string;
  rows: McpSummaryRow[];
  reviewPath?: string;
}

export const CANONICAL_ORIGIN = 'https://kerbfi.com';
export const DEFAULT_MCP_ENDPOINT = `${CANONICAL_ORIGIN}/mcp`;

export const SANDBOX_TICKERS = [
  'NVDA',
  'AAPL',
  'TSLA',
  'SPY',
  'QQQ',
  'MSTR',
  'META',
  'GOOGL',
  'XAU',
  'syrupUSDC',
] as const;

export type SandboxTicker = (typeof SANDBOX_TICKERS)[number];

const NOT_ADVICE_SUFFIX =
  /\s*Information only:\s*not an offer,\s*a solicitation or investment advice\.\s*Kerb does not execute trades\.\s*$/i;

export const AGENT_PRESETS: readonly AgentPreset[] = [
  {
    id: 'nvda-1000',
    label: 'Find cheapest $1,000 NVDA across 3 chains',
    toolName: 'kerb_compare_markets',
    arguments: { ticker: 'NVDA', side: 'buy', amount: '1000' },
    chainReview: true,
    ticker: 'NVDA',
    side: 'buy',
    amount: '1000',
  },
  {
    id: 'board-scan',
    label: 'Scan all 15 live stocks on the board',
    toolName: 'kerb_board',
    arguments: {},
  },
  {
    id: 'tsla-passport',
    label: 'Inspect TSLA issuer rules & pause controls',
    toolName: 'kerb_passport',
    arguments: { ticker: 'TSLA' },
    ticker: 'TSLA',
  },
  {
    id: 'gold-5000',
    label: 'Compare Gold (PAXG vs XAUt) for $5,000',
    toolName: 'kerb_compare_markets',
    arguments: { ticker: 'XAU', side: 'buy', amount: '5000' },
    ticker: 'XAU',
    side: 'buy',
    amount: '5000',
  },
];

export const FALLBACK_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'kerb_list_assets',
    title: 'List assets',
    description:
      'List every enabled underlying ticker and issuer token with contract address, decimals, conversion model, and verification status.',
    category: 'Discovery',
    readOnly: true,
  },
  {
    name: 'kerb_resolve_ticker',
    title: 'Resolve ticker',
    description:
      'Resolve one underlying ticker to its verified issuer contracts and on-chain shares-per-token conversion model.',
    category: 'Discovery',
    readOnly: true,
  },
  {
    name: 'kerb_board',
    title: 'Cross-issuer board',
    description:
      'Read live buy and sell prices per share, spreads, premiums vs reference, and cross-issuer price gaps for every enabled ticker.',
    category: 'Pricing',
    readOnly: true,
  },
  {
    name: 'kerb_best_price',
    title: 'Best price for a size',
    description:
      'Compare every Robinhood Chain issuer token at an exact USD buy or share sell size and rank routes in underlying-share terms.',
    category: 'Pricing',
    readOnly: true,
  },
  {
    name: 'kerb_compare_markets',
    title: 'Compare live markets',
    description:
      'Compare stocks, ETFs, Gold (XAU), USDY, and syrupUSDC across supported networks including Robinhood Chain, Solana, Ethereum, BNB Chain and Base.',
    category: 'Pricing',
    readOnly: true,
  },
  {
    name: 'kerb_prepare_review',
    title: 'Prepare review link',
    description:
      'Generate a fresh estimate and relative human review link for one chosen Robinhood Chain issuer with zero wallet custody.',
    category: 'Handoff',
    readOnly: true,
  },
  {
    name: 'kerb_depth',
    title: 'Liquidity depth',
    description:
      'Inspect price per underlying share and price impact at increasing USD trade sizes across Robinhood Chain pools.',
    category: 'Analytics',
    readOnly: true,
  },
  {
    name: 'kerb_premium_history',
    title: 'Premium history',
    description:
      'Query time-series premium and discount history vs the underlying share price across 1m, 5m, 1h, or 1d intervals.',
    category: 'Analytics',
    readOnly: true,
  },
  {
    name: 'kerb_premium_stats',
    title: 'Premium stats',
    description:
      'Read session-by-session premium and discount summary statistics for one ticker over the last 1 to 180 days.',
    category: 'Analytics',
    readOnly: true,
  },
  {
    name: 'kerb_passport',
    title: 'Token passport',
    description:
      'Inspect issuer token model, live shares-per-token, on-chain supply, transfer compliance contracts, pause managers, and restricted regions.',
    category: 'Compliance',
    readOnly: true,
  },
  {
    name: 'kerb_corporate_actions',
    title: 'Corporate actions',
    description:
      'Track dividends, stock splits, and observed multiplier or shares-per-token changes explained for each issuer model.',
    category: 'Compliance',
    readOnly: true,
  },
];

const FALLBACK_BY_NAME = new Map(FALLBACK_TOOLS.map((tool) => [tool.name, tool]));

let rpcCounter = 1;

function nextRpcId(): number {
  rpcCounter += 1;
  return rpcCounter;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatNumber(raw: string | number | null | undefined, maxDecimals = 2, minDecimals = 0): string {
  if (raw === null || raw === undefined) return '—';
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return typeof raw === 'string' ? raw : '—';
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: minDecimals,
    maximumFractionDigits: maxDecimals,
  }).format(n);
}

function formatPrice(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '—';
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return '—';
  const decimals = Math.abs(n) >= 100 ? 2 : Math.abs(n) >= 1 ? 3 : 4;
  return `$${formatNumber(n, decimals, 2)}`;
}

function formatQuantity(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '—';
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return '—';
  const decimals = Math.abs(n) >= 100 ? 2 : Math.abs(n) >= 1 ? 4 : 6;
  return formatNumber(n, decimals, 0);
}

function formatBps(bps: number | null): string | null {
  if (bps === null || !Number.isFinite(bps)) return null;
  const sign = bps > 0 ? '+' : '';
  return `${sign}${formatNumber(bps, 1, 0)} bps`;
}

function displayIssuer(issuer: string): string {
  if (issuer === 'robinhood') return 'Robinhood';
  if (issuer === 'ondo') return 'Ondo GM';
  return issuer;
}

/** Resolve the live Streamable HTTP MCP endpoint for the current origin, falling back to kerbfi.com. */
export function mcpEndpoint(origin?: string): string {
  const candidate =
    origin !== undefined
      ? origin.trim()
      : typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : '';

  if (!candidate) return DEFAULT_MCP_ENDPOINT;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return DEFAULT_MCP_ENDPOINT;
    return `${parsed.origin}/mcp`;
  } catch {
    return DEFAULT_MCP_ENDPOINT;
  }
}

/** Build zero-key setup snippets for the 5 supported MCP clients using the provided endpoint. */
export function buildAgentConfigs(endpoint: string): AgentSetupConfig[] {
  const target = endpoint.trim() || DEFAULT_MCP_ENDPOINT;
  const desktopJson = JSON.stringify(
    {
      mcpServers: {
        kerb: {
          url: target,
        },
      },
    },
    null,
    2,
  );

  const curlPayload = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'kerb_compare_markets',
      arguments: { ticker: 'NVDA', side: 'buy', amount: '1000' },
    },
  });

  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      fileHint: 'Terminal command',
      note: 'Registers Kerb over Streamable HTTP in Claude Code. Zero API keys required.',
      language: 'bash',
      snippet: `claude mcp add --transport http kerb ${target}`,
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      fileHint: 'claude_desktop_config.json',
      note: 'Open Claude Desktop → Settings → Developer → Edit Config, paste this block, then restart.',
      language: 'json',
      snippet: desktopJson,
    },
    {
      id: 'codex',
      label: 'Codex',
      fileHint: 'Terminal command',
      note: 'Connects Codex CLI directly to Kerb’s stateless read-only MCP endpoint.',
      language: 'bash',
      snippet: `codex mcp add kerb --url ${target}`,
    },
    {
      id: 'cursor',
      label: 'Cursor',
      fileHint: '.cursor/mcp.json',
      note: 'Save inside .cursor/mcp.json in your workspace or Cursor MCP settings and reload tools.',
      language: 'json',
      snippet: desktopJson,
    },
    {
      id: 'curl',
      label: 'cURL',
      fileHint: 'Streamable HTTP · JSON-RPC 2.0',
      note: 'Call any of the 11 read-only tools directly from scripts, workers, or custom agent runtimes.',
      language: 'bash',
      snippet: [
        `curl -X POST ${target} \\`,
        `  -H 'Content-Type: application/json' \\`,
        `  -H 'Accept: application/json, text/event-stream' \\`,
        `  -d '${curlPayload}'`,
      ].join('\n'),
    },
  ];
}

/** Normalize user-entered trade amount strings (strips $, commas, spaces) and checks validity. */
export function normalizeAmountInput(raw: string): string | null {
  const cleaned = raw.trim().replace(/[$,_\s]/g, '');
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  return cleaned;
}

/** Parse both application/json and text/event-stream MCP JSON-RPC 2.0 payloads. */
export function parseMcpResponse(text: string, contentType = ''): McpJsonRpcEnvelope {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Empty response from MCP endpoint.');

  const lowerType = contentType.toLowerCase();
  const looksLikeSse =
    lowerType.includes('text/event-stream') ||
    /^(?:event|data|id|retry):/m.test(trimmed);

  if (looksLikeSse) {
    const blocks = trimmed.split(/\r?\n\r?\n+/);
    const parsedEvents: McpJsonRpcEnvelope[] = [];
    for (const block of blocks) {
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
      }
      if (!dataLines.length) continue;
      const payload = dataLines.join('\n').trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed: unknown = JSON.parse(payload);
        if (isRecord(parsed)) parsedEvents.push(parsed as McpJsonRpcEnvelope);
      } catch {
        // Ignore non-JSON SSE control/heartbeat data frames.
      }
    }
    const rpcReply =
      parsedEvents.find((evt) => 'result' in evt || 'error' in evt) ??
      parsedEvents[parsedEvents.length - 1];
    if (!rpcReply) {
      throw new Error('Could not find a JSON-RPC payload in the event stream.');
    }
    return rpcReply;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Invalid JSON received from MCP endpoint.');
  }
  if (Array.isArray(parsed)) {
    const first = parsed.find((item) => isRecord(item) && ('result' in item || 'error' in item)) ?? parsed[0];
    if (isRecord(first)) return first as McpJsonRpcEnvelope;
    throw new Error('Unexpected empty batch response from MCP endpoint.');
  }
  if (!isRecord(parsed)) {
    throw new Error('Unexpected non-object response from MCP endpoint.');
  }
  return parsed as McpJsonRpcEnvelope;
}

/** Extract structured JSON payload from an MCP CallToolResult (prefers structuredContent, falls back to text). */
export function extractStructuredContent(result: unknown): Record<string, unknown> | null {
  if (!isRecord(result)) return null;
  if (isRecord(result.structuredContent)) return result.structuredContent;
  const content = result.content;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') {
        try {
          const parsed: unknown = JSON.parse(part.text);
          if (isRecord(parsed)) return parsed;
        } catch {
          // Non-JSON text block; continue.
        }
      }
    }
  }
  return null;
}

/** Send a JSON-RPC 2.0 POST request to the Kerb Streamable HTTP MCP endpoint. */
export async function callMcpTool<T = unknown>(
  endpoint: string,
  method: string,
  params?: Record<string, unknown>,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<McpCallOutcome<T>> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const elapsed = () =>
    Math.max(
      1,
      Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
    );

  const isToolShorthand = method.startsWith('kerb_');
  const rpcMethod = isToolShorthand ? 'tools/call' : method;
  const rpcParams = isToolShorthand ? { name: method, arguments: params ?? {} } : (params ?? {});

  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: nextRpcId(),
    method: rpcMethod,
    params: rpcParams,
  });

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body,
      signal,
    });

    const text = await response.text();
    const contentType = response.headers.get('content-type') ?? '';
    const latencyMs = elapsed();

    let envelope: McpJsonRpcEnvelope | null = null;
    if (text.trim()) {
      try {
        envelope = parseMcpResponse(text, contentType);
      } catch (parseErr) {
        if (!response.ok) {
          return {
            ok: false,
            latencyMs,
            result: null,
            error: `HTTP ${response.status} from MCP server.`,
          };
        }
        return {
          ok: false,
          latencyMs,
          result: null,
          error: parseErr instanceof Error ? parseErr.message : 'Unable to parse MCP response.',
        };
      }
    }

    if (!response.ok) {
      const serverError =
        asString(envelope?.error?.message) ??
        (isRecord(envelope?.error) ? asString(envelope.error.code) : null) ??
        `HTTP ${response.status} from MCP server.`;
      return { ok: false, latencyMs, result: null, error: serverError };
    }

    if (!envelope) {
      return { ok: false, latencyMs, result: null, error: 'Empty response from MCP server.' };
    }

    if (envelope.error) {
      return {
        ok: false,
        latencyMs,
        result: null,
        error: asString(envelope.error.message) ?? 'MCP server returned an error.',
      };
    }

    if (isRecord(envelope.result) && envelope.result.isError === true) {
      let toolErr = 'The MCP tool returned an error.';
      if (Array.isArray(envelope.result.content)) {
        const firstText = envelope.result.content.find(
          (item) => isRecord(item) && item.type === 'text' && typeof item.text === 'string',
        );
        if (isRecord(firstText) && typeof firstText.text === 'string') {
          toolErr = firstText.text;
        }
      }
      return {
        ok: false,
        latencyMs,
        result: envelope.result as T,
        error: toolErr,
      };
    }

    return {
      ok: true,
      latencyMs,
      result: (envelope.result ?? null) as T | null,
      error: null,
    };
  } catch (err) {
    const latencyMs = elapsed();
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, latencyMs, result: null, error: 'Request cancelled.' };
    }
    return {
      ok: false,
      latencyMs,
      result: null,
      error: err instanceof Error ? err.message : 'Unable to reach the MCP endpoint.',
    };
  }
}

/** Merge live tools/list items with local fallback metadata so all 11 tools display cleanly. */
export function normalizeListedTools(result: unknown): McpToolDescriptor[] {
  if (!isRecord(result) || !Array.isArray(result.tools)) return [...FALLBACK_TOOLS];
  const live: McpToolDescriptor[] = [];
  for (const item of result.tools) {
    if (!isRecord(item)) continue;
    const name = asString(item.name);
    if (!name) continue;
    const fallback = FALLBACK_BY_NAME.get(name);
    const rawDescription = asString(item.description)?.replace(NOT_ADVICE_SUFFIX, '').trim();
    const annotations = isRecord(item.annotations) ? item.annotations : null;
    live.push({
      name,
      title: asString(item.title) ?? fallback?.title ?? name,
      description: rawDescription || fallback?.description || 'Read-only Kerb MCP tool.',
      category: fallback?.category ?? 'Pricing',
      readOnly: annotations?.readOnlyHint !== false,
    });
  }
  return live.length ? live : [...FALLBACK_TOOLS];
}

/** Pick the #1 ranked Robinhood Chain issuer from a kerb_compare_markets payload, if available. */
export function pickTopRobinhoodIssuer(structuredContent: unknown): 'robinhood' | 'ondo' | null {
  if (!isRecord(structuredContent)) return null;
  const rhc = structuredContent.robinhoodChain;
  if (!isRecord(rhc) || !Array.isArray(rhc.routes)) return null;
  for (const route of rhc.routes) {
    if (!isRecord(route)) continue;
    if (route.issuer === 'robinhood' || route.issuer === 'ondo') return route.issuer;
  }
  return null;
}

/** Ensure a review link is strictly a relative Kerb comparison handoff path. */
export function safeReviewPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.startsWith('/dashboard/compare?') ? value : undefined;
}

function summarizeCompareMarkets(data: Record<string, unknown>): McpResultSummary {
  const ticker = asString(data.ticker) ?? 'Asset';
  const side = data.side === 'sell' ? 'sell' : 'buy';
  const amount = asString(data.amount) ?? '';
  const unit = asString(data.unit) ?? 'share';
  const unitPlural = unit === 'share' ? 'shares' : unit;

  interface CandidateRow extends McpSummaryRow {
    numericPrice: number | null;
    network: string;
  }

  const candidates: CandidateRow[] = [];
  const networks = new Set<string>();

  const rhc = isRecord(data.robinhoodChain) ? data.robinhoodChain : null;
  const refObj = rhc && isRecord(rhc.reference) ? rhc.reference : null;
  const refMid = refObj ? asString(refObj.mid) : null;

  if (rhc && Array.isArray(rhc.routes)) {
    for (const item of rhc.routes) {
      if (!isRecord(item)) continue;
      const issuer = displayIssuer(asString(item.issuer) ?? 'Issuer');
      const symbol = asString(item.symbol) ?? ticker;
      const execPrice = asString(item.execPricePerShare);
      const numPrice = execPrice ? Number(execPrice) : NaN;
      const outText =
        side === 'buy'
          ? `${formatQuantity(asString(item.expectedShares))} ${unitPlural}`
          : `${formatPrice(asString(item.expectedNetUsd))} net`;
      const prem = formatBps(asNumber(item.premiumBps));
      networks.add('Robinhood Chain');
      candidates.push({
        label: `${issuer} · ${symbol}`,
        detail: ['Robinhood Chain', outText, prem ? `${prem} vs ref` : null].filter(Boolean).join(' · '),
        value: Number.isFinite(numPrice) ? `${formatPrice(numPrice)} / ${unit}` : 'Unavailable',
        numericPrice: Number.isFinite(numPrice) ? numPrice : null,
        network: 'Robinhood Chain',
      });
    }
  }

  const other = isRecord(data.otherMarkets) ? data.otherMarkets : null;
  if (other && Array.isArray(other.offers)) {
    for (const item of other.offers) {
      if (!isRecord(item)) continue;
      const network = asString(item.network) ?? 'External';
      const source = asString(item.source) ?? 'DEX';
      const issuer = asString(item.issuer) ?? 'Issuer';
      const symbol = asString(item.symbol) ?? ticker;
      const res = isRecord(item.result) ? item.result : null;
      if (res) {
        const priceStr = asString(res.price);
        const numPrice = priceStr ? Number(priceStr) : NaN;
        const outStr = asString(res.output);
        const gasStr = asString(res.gasUsd);
        const outText =
          side === 'buy'
            ? `${formatQuantity(outStr)} ${unitPlural}`
            : `${formatPrice(outStr)} ${network === 'BNB Chain' ? 'Binance-Peg USDC' : 'USDC'}`;
        networks.add(network);
        candidates.push({
          label: `${issuer} · ${symbol}`,
          detail: [
            `${network} (${source})`,
            outText,
            gasStr ? `~$${formatNumber(gasStr, 2, 2)} gas` : null,
            'Comparison only',
          ]
            .filter(Boolean)
            .join(' · '),
          value: Number.isFinite(numPrice) ? `${formatPrice(numPrice)} / ${unit}` : 'Unavailable',
          numericPrice: Number.isFinite(numPrice) ? numPrice : null,
          network,
        });
      } else {
        candidates.push({
          label: `${issuer} · ${symbol}`,
          detail: `${network} (${source}) · Quote unavailable right now`,
          value: 'Unavailable',
          numericPrice: null,
          network,
        });
      }
    }
  }

  if (rhc && Array.isArray(rhc.refusals)) {
    for (const ref of rhc.refusals) {
      if (!isRecord(ref)) continue;
      const issuer = displayIssuer(asString(ref.issuer) ?? 'Issuer');
      const symbol = asString(ref.symbol) ?? ticker;
      const detail = asString(ref.detail) ?? asString(ref.code) ?? 'Route unavailable';
      candidates.push({
        label: `${issuer} · ${symbol}`,
        detail: `Robinhood Chain · ${detail}`,
        value: 'Unavailable',
        numericPrice: null,
        network: 'Robinhood Chain',
      });
    }
  }

  const priced = candidates.filter((c) => c.numericPrice !== null);
  const unpriced = candidates.filter((c) => c.numericPrice === null);

  priced.sort((a, b) => {
    const ap = a.numericPrice ?? 0;
    const bp = b.numericPrice ?? 0;
    return side === 'buy' ? ap - bp : bp - ap;
  });

  const ordered = [...priced, ...unpriced].map<McpSummaryRow>((entry, index) => ({
    label: entry.label,
    detail: entry.detail,
    value: entry.value,
    highlight: index === 0 && entry.numericPrice !== null,
  }));

  const best = priced[0];
  const sizeLabel = side === 'buy' ? `$${formatNumber(amount, 2, 0)} ${ticker}` : `${formatQuantity(amount)} ${ticker}`;
  const headline = best
    ? `Best ${side} quote for ${sizeLabel}: ${best.label} at ${best.value}`
    : `No live ${side} quotes returned for ${sizeLabel}`;

  const subtitleParts = [
    priced.length ? `${priced.length} live quote${priced.length === 1 ? '' : 's'}` : null,
    networks.size ? `${networks.size} chain${networks.size === 1 ? '' : 's'} checked` : null,
    refMid ? `Reference mid ${formatPrice(refMid)}` : null,
  ].filter(Boolean);

  return {
    headline,
    subtitle: subtitleParts.join(' · ') || undefined,
    rows: ordered,
  };
}

function summarizePrepareReview(data: Record<string, unknown>): McpResultSummary {
  const ticker = asString(data.ticker) ?? 'Stock';
  const side = data.side === 'sell' ? 'sell' : 'buy';
  const amount = asString(data.amount) ?? '';
  const route = isRecord(data.route) ? data.route : null;
  const issuer = displayIssuer(asString(route?.issuer) ?? 'Issuer');
  const symbol = asString(route?.symbol) ?? ticker;
  const routeLabel = asString(route?.routeLabel) ?? 'Robinhood Chain pool';
  const execPrice = asString(route?.execPricePerShare);
  const expectedOut =
    side === 'buy'
      ? `${formatQuantity(asString(route?.expectedShares))} shares`
      : `${formatPrice(asString(route?.expectedNetUsd))} USDG`;
  const minOut =
    side === 'buy'
      ? `${formatQuantity(asString(route?.minShares))} shares`
      : `${formatPrice(asString(route?.minNetUsd))} USDG`;
  const gasObj = isRecord(data.estimatedGas) ? data.estimatedGas : null;
  const gasUsd = asString(gasObj?.usd);
  const kerbFee = asString(data.kerbFeeUsd) ?? '0';
  const reviewLink = safeReviewPath(data.reviewPath);

  const rows: McpSummaryRow[] = [
    {
      label: `${issuer} · ${symbol}`,
      detail: `Robinhood Chain · ${routeLabel}`,
      value: execPrice ? `${formatPrice(execPrice)} / share` : 'Estimate ready',
      highlight: true,
    },
    {
      label: side === 'buy' ? 'Expected output' : 'Expected proceeds',
      detail: `Minimum after slippage: ${minOut}`,
      value: expectedOut,
    },
    {
      label: 'Estimated fees',
      detail: `Kerb fee $${formatNumber(kerbFee, 2, 2)} · Wallet signs separately`,
      value: gasUsd ? `~$${formatNumber(gasUsd, 2, 2)} gas` : 'Network gas separate',
    },
  ];

  const sizeLabel = side === 'buy' ? `$${formatNumber(amount, 2, 0)} USDG` : `${formatQuantity(amount)} shares`;
  return {
    headline: `Verified ${issuer} review link ready for ${ticker} (${sizeLabel})`,
    subtitle: 'Pinned to one issuer with zero calldata, wallet access, or signature.',
    rows,
    reviewPath: reviewLink,
  };
}

function summarizeBoard(data: Record<string, unknown>): McpResultSummary {
  const probeUsd = asString(data.probeUsd) ?? '100';
  const rawRows = Array.isArray(data.rows) ? data.rows : [];

  interface BoardEntry extends McpSummaryRow {
    gap: number;
    hasPrice: boolean;
  }

  const parsed: BoardEntry[] = [];
  let pricedTickers = 0;

  for (const item of rawRows) {
    if (!isRecord(item)) continue;
    const ticker = asString(item.ticker) ?? '?';
    const name = asString(item.name) ?? ticker;
    const listings = Array.isArray(item.listings) ? item.listings : [];
    const gap = asNumber(item.crossIssuerBuyGapBps);
    const refObj = isRecord(item.reference) ? item.reference : null;
    const refMid = refObj ? asString(refObj.mid) : null;

    let bestBuy = Infinity;
    const issuerDetails: string[] = [];

    for (const listing of listings) {
      if (!isRecord(listing)) continue;
      const issuer = displayIssuer(asString(listing.issuer) ?? 'Issuer');
      const buyStr = asString(listing.buyPerShare);
      const buyNum = buyStr ? Number(buyStr) : NaN;
      if (Number.isFinite(buyNum)) {
        if (buyNum < bestBuy) bestBuy = buyNum;
        issuerDetails.push(`${issuer} ${formatPrice(buyNum)}`);
      } else {
        issuerDetails.push(`${issuer} n/a`);
      }
    }

    const hasPrice = Number.isFinite(bestBuy);
    if (hasPrice) pricedTickers += 1;

    const detailParts = [
      issuerDetails.join(' · ') || asString(item.error) || 'Quotes unavailable',
      gap !== null ? `Gap ${formatNumber(gap, 1, 0)} bps` : refMid ? `Ref ${formatPrice(refMid)}` : null,
    ].filter(Boolean);

    parsed.push({
      label: `${ticker} · ${name}`,
      detail: detailParts.join(' · '),
      value: hasPrice ? formatPrice(bestBuy) : 'Unavailable',
      gap: gap ?? -1,
      hasPrice,
    });
  }

  let bestHighlightIdx = -1;
  let largestGap = -1;
  parsed.forEach((row, index) => {
    if (row.gap > largestGap) {
      largestGap = row.gap;
      bestHighlightIdx = index;
    }
  });
  if (bestHighlightIdx < 0) {
    bestHighlightIdx = parsed.findIndex((row) => row.hasPrice);
  }

  const rows: McpSummaryRow[] = parsed.map((row, index) => ({
    label: row.label,
    detail: row.detail,
    value: row.value,
    highlight: index === bestHighlightIdx,
  }));

  return {
    headline: `${rawRows.length} live stock${rawRows.length === 1 ? '' : 's'} scanned on the cross-issuer board`,
    subtitle: `${pricedTickers} live priced at ~$${formatNumber(probeUsd, 0, 0)} probe size on Robinhood Chain pools.`,
    rows,
  };
}

function summarizePassport(data: Record<string, unknown>): McpResultSummary {
  const ticker = asString(data.ticker) ?? 'Token';
  const passports = Array.isArray(data.passports) ? data.passports : [];
  const rows: McpSummaryRow[] = [];
  let rightsNote: string | undefined;

  for (const item of passports) {
    if (!isRecord(item)) continue;
    const listing = isRecord(item.listing) ? item.listing : null;
    const issuerObj = isRecord(item.issuer) ? item.issuer : null;
    const controls = isRecord(item.controls) ? item.controls : null;
    const conversion = isRecord(item.conversion) ? item.conversion : null;
    const restricted = isRecord(item.restrictedRegions) ? item.restrictedRegions : null;

    const issuerId = asString(listing?.issuer) ?? asString(controls?.issuer) ?? 'issuer';
    const issuerLabel = asString(issuerObj?.name) ?? displayIssuer(issuerId);
    const symbol = asString(listing?.symbol) ?? ticker;
    const verified = listing?.verified === true;
    const regionCount = Array.isArray(restricted?.countries) ? restricted.countries.length : null;
    const sharesPerToken = conversion ? asString(conversion.sharesPerToken) : null;
    const conversionPaused = conversion?.paused === true;

    if (!rightsNote && asString(issuerObj?.rightsNote)) {
      rightsNote = asString(issuerObj?.rightsNote) ?? undefined;
    }

    const detailBits: string[] = [];
    if (controls?.issuer === 'robinhood') {
      const status = asString(controls.issuerStatus) ?? 'Active';
      const tradable =
        controls.tradableNow === true
          ? 'Session open'
          : controls.tradableNow === false
            ? 'Session closed'
            : 'Session status n/a';
      detailBits.push(`ERC-8056 multiplier`, `Status: ${status}`, tradable);
    } else if (controls?.issuer === 'ondo') {
      const hasCompliance = isRecord(controls.compliance);
      const hasPauseMgr = isRecord(controls.tokenPauseManager);
      const oraclePaused = controls.sValuePaused === true;
      detailBits.push(
        `sValue oracle`,
        hasCompliance ? 'Compliance contract active' : 'No compliance contract',
        hasPauseMgr ? 'Pause manager active' : 'No pause manager',
        oraclePaused ? 'Oracle paused' : 'Oracle live',
      );
    }
    if (regionCount !== null) {
      detailBits.push(`${regionCount} restricted regions`);
    }

    const value = conversionPaused
      ? 'Paused'
      : sharesPerToken
        ? `${formatQuantity(sharesPerToken)} sh/tok`
        : 'Unverified';

    rows.push({
      label: `${issuerLabel} · ${symbol}`,
      detail: detailBits.join(' · ') || 'On-chain issuer fact sheet',
      value,
      highlight: verified && !conversionPaused,
    });
  }

  return {
    headline: `${ticker} Token Passport · ${passports.length} issuer${passports.length === 1 ? '' : 's'} verified`,
    subtitle: rightsNote ?? 'Live on-chain conversion, transfer compliance, and pause controls.',
    rows,
  };
}

function summarizeGeneric(toolName: string, data: unknown): McpResultSummary {
  if (!isRecord(data)) {
    return {
      headline: `${toolName} completed`,
      rows: [{ label: 'Response', detail: 'Returned raw value', value: String(data ?? 'OK'), highlight: true }],
    };
  }

  const rows: McpSummaryRow[] = [];
  for (const [key, val] of Object.entries(data).slice(0, 6)) {
    if (Array.isArray(val)) {
      rows.push({
        label: key,
        detail: `${val.length} item${val.length === 1 ? '' : 's'} returned`,
        value: `${val.length}`,
      });
    } else if (isRecord(val)) {
      rows.push({
        label: key,
        detail: `${Object.keys(val).length} field${Object.keys(val).length === 1 ? '' : 's'}`,
        value: 'Object',
      });
    } else if (val !== null && val !== undefined) {
      rows.push({
        label: key,
        detail: 'Returned field',
        value: String(val),
      });
    }
  }

  if (rows.length > 0) rows[0] = { ...rows[0], highlight: true };

  return {
    headline: `${toolName} returned live data`,
    rows,
    reviewPath: safeReviewPath(data.reviewPath),
  };
}

/** Extract concise, human-readable highlights from any Kerb MCP structuredContent payload. */
export function summarizeMcpResult(toolName: string, structuredContent: unknown): McpResultSummary {
  if (isRecord(structuredContent)) {
    if (toolName === 'kerb_compare_markets') return summarizeCompareMarkets(structuredContent);
    if (toolName === 'kerb_prepare_review') return summarizePrepareReview(structuredContent);
    if (toolName === 'kerb_board') return summarizeBoard(structuredContent);
    if (toolName === 'kerb_passport') return summarizePassport(structuredContent);
  }
  return summarizeGeneric(toolName, structuredContent);
}
