import { localize } from './locale';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Loader2,
  Play,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { ApiConfig } from '../../src/client';
import { AssetLogo } from './components/AssetLogo';
import { Footer, Navbar } from './components/shared';
import {
  AGENT_PRESETS,
  FALLBACK_TOOLS,
  SANDBOX_TICKERS,
  buildAgentConfigs,
  callMcpTool,
  extractStructuredContent,
  mcpEndpoint,
  normalizeAmountInput,
  normalizeListedTools,
  pickTopRobinhoodIssuer,
  safeReviewPath,
  summarizeMcpResult,
  type AgentClientId,
  type AgentPreset,
  type McpResultSummary,
  type McpToolDescriptor,
  type SandboxTicker,
} from './agentsModel';
import './agents.css';

interface TraceState {
  status: 'idle' | 'running' | 'done' | 'error';
  toolName: string;
  requestArgs: Record<string, unknown>;
  chainedReviewIssuer: 'robinhood' | 'ondo' | null;
  latencyMs: number | null;
  summary: McpResultSummary | null;
  reviewPath: string | null;
  reviewNote: string | null;
  rawPayload: unknown;
  error: string | null;
}

const INITIAL_TRACE: TraceState = {
  status: 'idle',
  toolName: 'kerb_compare_markets',
  requestArgs: { ticker: 'NVDA', side: 'buy', amount: '1000' },
  chainedReviewIssuer: null,
  latencyMs: null,
  summary: null,
  reviewPath: null,
  reviewNote: null,
  rawPayload: null,
  error: null,
};

async function copyText(value: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    // Fall through to selection-based fallback below.
  }
  if (typeof document === 'undefined') return false;
  const area = document.createElement('textarea');
  area.value = value;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(area);
  }
  return ok;
}

function formatArgsInline(args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  if (!entries.length) return '{} (no arguments)';
  return entries.map(([key, value]) => `${key}: ${String(value)}`).join(' · ');
}

export function AgentsPage({ config }: { config?: ApiConfig | null } = {}) {
  const endpoint = mcpEndpoint();
  const setupConfigs = buildAgentConfigs(endpoint);

  const [tools, setTools] = useState<McpToolDescriptor[]>(() => [...FALLBACK_TOOLS]);
  const [toolsVerified, setToolsVerified] = useState(false);

  const [activeTab, setActiveTab] = useState<AgentClientId>('claude-code');
  const [copiedId, setCopiedId] = useState<'endpoint' | 'snippet' | null>(null);

  const [selectedPresetId, setSelectedPresetId] = useState<string | null>('nvda-1000');
  const [ticker, setTicker] = useState<SandboxTicker>('NVDA');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('1000');
  const [formError, setFormError] = useState<string | null>(null);
  const [trace, setTrace] = useState<TraceState>(INITIAL_TRACE);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void callMcpTool(endpoint, 'tools/list', {}, controller.signal).then((outcome) => {
      if (controller.signal.aborted) return;
      if (outcome.ok && outcome.result) {
        setTools(normalizeListedTools(outcome.result));
        setToolsVerified(true);
      }
    });
    return () => {
      controller.abort();
    };
  }, [endpoint]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      activeAbortRef.current?.abort();
    },
    [],
  );

  async function handleCopy(kind: 'endpoint' | 'snippet', value: string) {
    if (await copyText(value)) {
      setCopiedId(kind);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(null), 1800);
    }
  }

  async function executeQuery(
    toolName: string,
    args: Record<string, unknown>,
    options: { chainReview?: boolean; presetId?: string | null } = {},
  ) {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setFormError(null);
    if (options.presetId !== undefined) setSelectedPresetId(options.presetId);

    setTrace({
      status: 'running',
      toolName,
      requestArgs: args,
      chainedReviewIssuer: null,
      latencyMs: null,
      summary: null,
      reviewPath: null,
      reviewNote: null,
      rawPayload: null,
      error: null,
    });

    const outcome = await callMcpTool(
      endpoint,
      'tools/call',
      { name: toolName, arguments: args },
      controller.signal,
    );

    if (controller.signal.aborted) return;

    if (!outcome.ok) {
      setTrace({
        status: 'error',
        toolName,
        requestArgs: args,
        chainedReviewIssuer: null,
        latencyMs: outcome.latencyMs,
        summary: null,
        reviewPath: null,
        reviewNote: null,
        rawPayload: outcome.result,
        error: outcome.error ?? 'The live MCP call failed. Try again shortly.',
      });
      return;
    }

    const structured = extractStructuredContent(outcome.result);
    const summary = summarizeMcpResult(toolName, structured);
    let reviewLink = summary.reviewPath ?? null;
    let reviewIssuer: 'robinhood' | 'ondo' | null = null;
    let reviewNote: string | null = null;
    let totalLatency = outcome.latencyMs;
    let rawPayload: unknown = {
      request: { jsonrpc: '2.0', method: 'tools/call', params: { name: toolName, arguments: args } },
      response: outcome.result,
    };

    if (options.chainReview && toolName === 'kerb_compare_markets') {
      const topIssuer = pickTopRobinhoodIssuer(structured);
      const reqTicker = typeof args.ticker === 'string' ? args.ticker : '';
      const reqSide = args.side === 'sell' ? 'sell' : 'buy';
      const reqAmount = typeof args.amount === 'string' ? args.amount : '';

      if (topIssuer && reqTicker && reqAmount) {
        reviewIssuer = topIssuer;
        const reviewArgs = {
          ticker: reqTicker,
          side: reqSide,
          amount: reqAmount,
          issuer: topIssuer,
        };
        const reviewOutcome = await callMcpTool(
          endpoint,
          'tools/call',
          { name: 'kerb_prepare_review', arguments: reviewArgs },
          controller.signal,
        );
        if (controller.signal.aborted) return;

        totalLatency += reviewOutcome.latencyMs;
        if (reviewOutcome.ok) {
          const reviewStructured = extractStructuredContent(reviewOutcome.result);
          reviewLink = safeReviewPath(reviewStructured?.reviewPath) ?? null;
          reviewNote = reviewLink
            ? `Pinned to #1 Robinhood Chain issuer (${topIssuer === 'robinhood' ? 'Robinhood' : 'Ondo GM'}) via kerb_prepare_review.`
            : 'Comparison completed without a Robinhood Chain review link.';
        } else {
          reviewNote = 'Comparison succeeded; review handoff is currently unavailable for this size.';
        }

        rawPayload = {
          steps: [
            rawPayload,
            {
              request: {
                jsonrpc: '2.0',
                method: 'tools/call',
                params: { name: 'kerb_prepare_review', arguments: reviewArgs },
              },
              response: reviewOutcome.result ?? { error: reviewOutcome.error },
            },
          ],
        };
      } else {
        reviewNote = 'External comparison only — no Robinhood Chain execution route for this asset.';
      }
    }

    setTrace({
      status: 'done',
      toolName,
      requestArgs: args,
      chainedReviewIssuer: reviewIssuer,
      latencyMs: totalLatency,
      summary,
      reviewPath: reviewLink,
      reviewNote,
      rawPayload,
      error: null,
    });
  }

  function handlePresetClick(preset: AgentPreset) {
    if (preset.ticker && (SANDBOX_TICKERS as readonly string[]).includes(preset.ticker)) {
      setTicker(preset.ticker as SandboxTicker);
    }
    if (preset.side) setSide(preset.side);
    if (preset.amount) setAmount(preset.amount);
    void executeQuery(preset.toolName, preset.arguments, {
      chainReview: preset.chainReview,
      presetId: preset.id,
    });
  }

  function handleCustomSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = normalizeAmountInput(amount);
    if (!cleaned) {
      setFormError('Enter a positive amount, such as 1000 or 2.5.');
      return;
    }
    const supportsChainReview = ticker !== 'XAU' && ticker !== 'syrupUSDC';
    void executeQuery(
      'kerb_compare_markets',
      { ticker, side, amount: cleaned },
      { chainReview: supportsChainReview, presetId: null },
    );
  }

  const activeConfig = setupConfigs.find((item) => item.id === activeTab) ?? setupConfigs[0];
  const isRunning = trace.status === 'running';
  const compareFallbackHref = `/dashboard/compare?ticker=${encodeURIComponent(ticker)}`;

  return (
    <>
      <Navbar config={config} />
      <main id="main" className="agents-page">
        <section className="agents-hero">
          <div className="agents-hero-accent" aria-hidden="true" />
          <div className="agents-hero-inner">
            <span className="agents-eyebrow">KERB AGENTS · KEYLESS MCP</span>
            <h1>
              Give your AI agent live stock prices. <em>Keep your keys.</em>
            </h1>
            <p className="agents-lead">
              Connect Claude, Codex, Cursor, or your own bot to 11 live read-only market tools.
              Zero API keys. Zero wallet custody.
            </p>

            <div className="agents-endpoint-bar">
              <span className="agents-method-tag">POST</span>
              <code className="agents-endpoint-url">{endpoint}</code>
              <div className="agents-endpoint-actions">
                <button
                  type="button"
                  className="agents-copy-btn"
                  data-copied={copiedId === 'endpoint' ? 'true' : 'false'}
                  onClick={() => void handleCopy('endpoint', endpoint)}
                  aria-label={copiedId === 'endpoint' ? 'MCP endpoint copied' : 'Copy MCP endpoint'}
                >
                  {copiedId === 'endpoint' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedId === 'endpoint' ? 'Copied ✓' : 'Copy'}
                </button>
                <span className="agents-live-pill">
                  <span className="agents-live-dot" aria-hidden="true" />
                  Live · Read-only
                </span>
              </div>
            </div>

            <div className="agents-hero-meta">
              <span className="agents-verified-tag" role="status" aria-live="polite">
                <ShieldCheck size={15} aria-hidden="true" />
                {toolsVerified
                  ? `${tools.length} live tools verified`
                  : `${tools.length} read-only tools ready`}
              </span>
              <span>Streamable HTTP · Stateless JSON-RPC 2.0 · No wallet signatures</span>
            </div>
          </div>
        </section>

        <section className="agents-section" aria-labelledby="sandbox-heading">
          <div className="agents-section-head">
            <div>
              <span className="agents-eyebrow">LIVE IN-BROWSER RUNNER</span>
              <h2 id="sandbox-heading">
                Run a real <em>MCP call</em> right now.
              </h2>
              <p>
                Pick a preset or build your own stock query. This hits the exact same{' '}
                <code>POST /mcp</code> endpoint your AI agent uses.
              </p>
            </div>
          </div>

          <div className="agents-sandbox-card">
            <div className="agents-presets-label">1-Click Agent Queries</div>
            <div className="agents-presets" role="group" aria-label="Preset agent queries">
              {AGENT_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="agents-preset-chip"
                  aria-pressed={selectedPresetId === preset.id}
                  disabled={isRunning}
                  onClick={() => handlePresetClick(preset)}
                >
                  <span>{preset.label}</span>
                  <Play size={15} aria-hidden="true" />
                </button>
              ))}
            </div>

            <form className="agents-controls" onSubmit={handleCustomSubmit}>
              <label className="agents-field">
                <AssetLogo ticker={ticker} />
                <span className="agents-select-wrap">
                  <select
                    aria-label="Select ticker"
                    value={ticker}
                    onChange={(event) => {
                      setTicker(event.target.value as SandboxTicker);
                      setSelectedPresetId(null);
                    }}
                  >
                    {SANDBOX_TICKERS.map((symbol) => (
                      <option key={symbol} value={symbol}>
                        {symbol}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} className="agents-select-chevron" aria-hidden="true" />
                </span>
              </label>

              <div className="agents-side-toggle" role="group" aria-label="Trade side">
                <button
                  type="button"
                  aria-pressed={side === 'buy'}
                  onClick={() => {
                    setSide('buy');
                    setSelectedPresetId(null);
                  }}
                >
                  {localize("Buy")}
                </button>
                <button
                  type="button"
                  aria-pressed={side === 'sell'}
                  onClick={() => {
                    setSide('sell');
                    setSelectedPresetId(null);
                  }}
                >
                  {localize("Sell")}
                </button>
              </div>

              <label className="agents-field">
                <span className="agents-field-label">
                  {side === 'buy' ? 'USD' : ticker === 'XAU' ? 'Troy oz' : localize("Shares")}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  className="agents-amount-input"
                  aria-label={side === 'buy' ? 'USD amount' : 'Underlying amount'}
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    setSelectedPresetId(null);
                    if (formError) setFormError(null);
                  }}
                  placeholder={side === 'buy' ? '1000' : '5'}
                />
              </label>

              <button type="submit" className="agents-run-btn" disabled={isRunning}>
                {isRunning ? (
                  <>
                    <Loader2 size={16} className="agents-spin" aria-hidden="true" />
                    Running…
                  </>
                ) : (
                  <>
                    <Sparkles size={15} aria-hidden="true" />
                    Run Live MCP Query
                  </>
                )}
              </button>
            </form>

            {formError && (
              <p className="agents-form-error" role="alert">
                {formError}
              </p>
            )}

            <div className="agents-trace" aria-live="polite">
              <article
                className={`agents-step ${trace.status !== 'idle' ? 'agents-step--active' : ''}`}
              >
                <div className="agents-step-head">
                  <div className="agents-step-title">
                    <span className="agents-step-num">01</span>
                    <h3>Tool Call Sent</h3>
                  </div>
                  <Terminal size={15} color="#929d96" aria-hidden="true" />
                </div>

                <div className="agents-call-pill">
                  <code>
                    POST /mcp · {trace.toolName}
                  </code>
                  <div className="agents-call-args">{formatArgsInline(trace.requestArgs)}</div>
                </div>

                {trace.chainedReviewIssuer && (
                  <p className="agents-step-note">
                    Chained <code>kerb_prepare_review</code> for top issuer (
                    <code>{trace.chainedReviewIssuer}</code>) to generate your human review link.
                  </p>
                )}

                <p className="agents-step-note">
                  {trace.status === 'idle'
                    ? 'Click any preset or Run Live MCP Query to send a live JSON-RPC 2.0 request.'
                    : 'Sent directly from this browser with zero API keys and zero wallet permissions.'}
                </p>
              </article>

              <article
                className={`agents-step ${trace.status === 'done' ? 'agents-step--active' : ''}`}
              >
                <div className="agents-step-head">
                  <div className="agents-step-title">
                    <span className="agents-step-num">02</span>
                    <h3>Live Market Result</h3>
                  </div>
                  {trace.latencyMs !== null && (
                    <span className="agents-latency-badge">{trace.latencyMs} ms</span>
                  )}
                </div>

                {trace.status === 'idle' && (
                  <p className="agents-step-note">
                    Quotes from supported networks appear here
                    in plain English alongside the full JSON-RPC payload.
                  </p>
                )}

                {trace.status === 'running' && (
                  <p className="agents-step-note">
                    Querying live pools and issuer oracles via <code>{trace.toolName}</code>…
                  </p>
                )}

                {trace.status === 'error' && (
                  <div className="agents-error-box" role="alert">
                    {trace.error}
                  </div>
                )}

                {trace.status === 'done' && trace.summary && (
                  <>
                    <div className="agents-result-headline">{trace.summary.headline}</div>
                    {trace.summary.subtitle && (
                      <p className="agents-result-sub">{trace.summary.subtitle}</p>
                    )}
                    <div className="agents-result-list">
                      {trace.summary.rows.map((row, idx) => (
                        <div
                          key={`${row.label}-${idx}`}
                          className={`agents-result-row ${
                            row.highlight ? 'agents-result-row--best' : ''
                          }`}
                        >
                          <div className="agents-result-row-copy">
                            <strong>{row.label}</strong>
                            <span>{row.detail}</span>
                          </div>
                          <span className="agents-result-value">{row.value}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {trace.rawPayload !== null && (
                  <details className="agents-raw-json">
                    <summary>Raw JSON-RPC payload</summary>
                    <pre>
                      <code>{JSON.stringify(trace.rawPayload, null, 2)}</code>
                    </pre>
                  </details>
                )}
              </article>

              <article
                className={`agents-step ${trace.reviewPath ? 'agents-step--ready' : ''}`}
              >
                <div className="agents-step-head">
                  <div className="agents-step-title">
                    <span className="agents-step-num">03</span>
                    <h3>Human Handoff</h3>
                  </div>
                </div>

                <p className="agents-handoff-tagline">
                  The agent finds the deal. Your wallet signs the trade.
                </p>

                {trace.reviewPath ? (
                  <>
                    <a href={trace.reviewPath} className="agents-review-cta">
                      Open Verified Review Link
                      <ArrowRight size={16} aria-hidden="true" />
                    </a>
                    {trace.reviewNote && <p className="agents-step-note">{trace.reviewNote}</p>}
                  </>
                ) : trace.status === 'done' ? (
                  <>
                    <p className="agents-step-note">
                      {trace.reviewNote ??
                        'Read-only market inspection. Run any Robinhood Chain stock comparison to generate a pinned review link.'}
                    </p>
                    <a href={compareFallbackHref} className="agents-secondary-link">
                      Open Compare Console
                      <ArrowRight size={15} aria-hidden="true" />
                    </a>
                  </>
                ) : (
                  <p className="agents-step-note">
                    When your agent runs a stock comparison, <code>kerb_prepare_review</code>{' '}
                    returns a verified <code>/dashboard/compare</code> review link pinned to one
                    issuer — never raw calldata.
                  </p>
                )}

                <div className="agents-handoff-facts">
                  <span>
                    <ShieldCheck size={14} aria-hidden="true" />
                    Zero private keys shared with any AI model
                  </span>
                  <span>
                    <ShieldCheck size={14} aria-hidden="true" />
                    Fresh quote and eligibility re-checked in browser
                  </span>
                </div>
              </article>
            </div>
          </div>
        </section>

        <section className="agents-section agents-setup" aria-labelledby="setup-heading">
          <div className="agents-setup-accent" aria-hidden="true" />
          <div className="agents-section-head">
            <div>
              <span className="agents-eyebrow">10-SECOND SETUP</span>
              <h2 id="setup-heading">
                Copy, paste, <em>connected.</em>
              </h2>
              <p>
                Drop one line into Claude Code, Claude Desktop, Codex, Cursor, or any HTTP script.
              </p>
            </div>
          </div>

          <div className="agents-setup-card">
            <div className="agents-tabs" role="tablist" aria-label="Agent client setup snippets">
              {setupConfigs.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  id={`agent-tab-${item.id}`}
                  aria-selected={activeConfig.id === item.id}
                  aria-controls={`agent-panel-${item.id}`}
                  className="agents-tab"
                  onClick={() => {
                    setActiveTab(item.id);
                    if (copiedId === 'snippet') setCopiedId(null);
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div
              role="tabpanel"
              id={`agent-panel-${activeConfig.id}`}
              aria-labelledby={`agent-tab-${activeConfig.id}`}
              className="agents-code-shell"
            >
              <div className="agents-code-bar">
                <span className="agents-code-hint">{activeConfig.fileHint}</span>
                <button
                  type="button"
                  className="agents-copy-btn"
                  data-copied={copiedId === 'snippet' ? 'true' : 'false'}
                  onClick={() => void handleCopy('snippet', activeConfig.snippet)}
                >
                  {copiedId === 'snippet' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedId === 'snippet' ? 'Copied ✓' : 'Copy snippet'}
                </button>
              </div>
              <pre className="agents-code-pre">
                <code>{activeConfig.snippet}</code>
              </pre>
            </div>

            <p className="agents-setup-note">{activeConfig.note}</p>
          </div>
        </section>

        <section className="agents-section" aria-labelledby="tools-heading">
          <div className="agents-section-head">
            <div>
              <span className="agents-eyebrow">ALL {tools.length} LIVE TOOLS</span>
              <h2 id="tools-heading">
                Every market check, <em>read-only.</em>
              </h2>
              <p>
                One stateless endpoint covers discovery, cross-chain quotes, depth, premium
                history, token passports, corporate actions, and human review handoffs.
              </p>
            </div>
            <span className="agents-live-pill">
              <span className="agents-live-dot" aria-hidden="true" />
              {toolsVerified ? `${tools.length} live tools verified` : `${tools.length} tools · Read-only`}
            </span>
          </div>

          <div className="agents-tools-grid">
            {tools.map((tool) => (
              <article key={tool.name} className="agents-tool-card">
                <div className="agents-tool-top">
                  <code className="agents-tool-name">{tool.name}</code>
                  <span className="agents-readonly-tag">Read-only</span>
                </div>
                <h3>{tool.title}</h3>
                <p>{tool.description}</p>
              </article>
            ))}
          </div>

          <p className="agents-tools-disclosure">
            Information only: not an offer, solicitation, or investment advice. Kerb MCP tools
            cannot build, sign, or send transactions.
          </p>
        </section>
      </main>
      <Footer config={config} />
    </>
  );
}
