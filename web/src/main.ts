/**
 * Kerb web client: a small hash-routed app.
 *   #/              board: every ticker x issuer in real-share terms, plus what's moving
 *   #/t/:ticker     ticker page: issuer passports, size comparison (and trading in trade mode), history, depth, corporate actions
 *   #/actions       corporate actions across all tickers, explained per token model
 *   #/developers    REST API and keyless MCP server
 * Trading is wallet-only: every approval, permit and swap is signed in the user's wallet. The server never sees keys.
 */
import { createPublicClient, createWalletClient, custom, defineChain, formatUnits, http, type Address, type WalletClient } from 'viem';

type Json = any;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let config: Json;
let assets: Json;
let wallet: WalletClient | null = null;
let account: Address | null = null;
let side: 'buy' | 'sell' = 'buy';
let lastQuote: Json = null;
let flow: { buildId: string; steps: Json[]; attestation: Json; quote: Json; route: Json } | null = null;
let boardTimer: ReturnType<typeof setInterval> | null = null;
let currentTicker: string | null = null;
let detailDays = 1;

const isTrade = () => config?.mode === 'trade';

// ---------- formatting
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const money = (v: string | number | null | undefined, d = 2) => (v === null || v === undefined || v === '' ? '—' : `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })}`);
const bps = (v: number | null | undefined) => (typeof v !== 'number' ? '—' : `${v > 0 ? '+' : ''}${v} bps`);
const cls = (v: number | null | undefined) => (typeof v !== 'number' ? 'na' : Math.abs(v) >= 50 ? 'pos' : '');
const issuerName = (i: string) => (i === 'robinhood' ? 'Robinhood' : i === 'ondo' ? 'Ondo' : i);
const shortAddr = (a: string) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—');
const FLAG_TEXT: Record<string, string> = {
  CORPORATE_ACTION_PENDING: 'corporate action pending', REFERENCE_STALE: 'reference price is stale', REFERENCE_UNAVAILABLE: 'no reference price',
  PREMIUM_HIGH: 'above reference price', DISCOUNT_HIGH: 'below reference price', IMPACT_HIGH: 'high price impact',
  TRADING_HALT: 'underlying trading halted', ISSUER_SESSION_CLOSED: 'issuer session closed', ONDO_COMPLIANCE_CHECKED_ON_TRANSFER: 'issuer checks transfers',
};

async function api(path: string, init?: RequestInit): Promise<Json> {
  const r = await fetch(path, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j?.error?.message ?? `HTTP ${r.status}`), { code: j?.error?.code, status: r.status });
  return j;
}

function banner(text: string, bad = false) {
  const b = $('banner');
  b.hidden = !text;
  b.textContent = text;
  b.className = `banner${bad ? ' bad' : ''}`;
}

// ---------- market session (US equities, New York time)
function marketSession(d = new Date()): { key: 'regular' | 'off_hours' | 'weekend'; label: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(d).map((p) => [p.type, p.value]));
  const mins = (Number(parts.hour) % 24) * 60 + Number(parts.minute);
  if (parts.weekday === 'Sat' || parts.weekday === 'Sun') return { key: 'weekend', label: 'US market closed (weekend): tokens can drift from the real share' };
  if (mins >= 570 && mins < 960) return { key: 'regular', label: 'US market open' };
  return { key: 'off_hours', label: 'US market closed: tokens can drift from the real share' };
}
function renderSession() {
  const s = marketSession();
  const el = $('session');
  el.textContent = s.key === 'regular' ? '● US market open' : s.key === 'weekend' ? '● Weekend' : '● After hours';
  el.title = s.label;
  el.className = `session ${s.key}`;
}

// ---------- router
function route() {
  if (boardTimer) { clearInterval(boardTimer); boardTimer = null; }
  const h = location.hash.replace(/^#/, '') || '/';
  const [, a, b] = h.split('/');
  document.querySelectorAll<HTMLAnchorElement>('[data-nav]').forEach((n) => n.classList.toggle('active', n.dataset.nav === (a === 't' || !a ? 'board' : a)));
  window.scrollTo(0, 0);
  if (a === 't' && b) return viewTicker(decodeURIComponent(b).toUpperCase());
  if (a === 'actions') return viewActions();
  if (a === 'developers') return viewDevelopers();
  return viewBoard();
}

// =====================================================================================
// Board
// =====================================================================================
function viewBoard() {
  currentTicker = null;
  $('view').innerHTML = `
    <div class="page-head"><div>
      <h1>Same stock, every issuer</h1>
      <p class="sub">Robinhood and Ondo both issue tokens for the same stocks on Robinhood Chain. Kerb prices each one in real shares, so you can see which is cheaper, how far it trades from the actual stock, and where size can trade.</p>
    </div><span class="ref" id="board-asof"></span></div>
    <div class="movers" id="movers"></div>
    <section class="card"><div class="table-wrap"><table class="grid">
      <thead><tr><th>Stock</th><th>Real share</th><th>Robinhood buy</th><th>Robinhood sell</th><th>Ondo buy</th><th>Ondo sell</th><th>Issuer gap</th></tr></thead>
      <tbody id="board-body"><tr><td colspan="7" class="na">Loading live prices from Robinhood Chain…</td></tr></tbody>
    </table></div>
    <p class="ref">Price per real share to buy or sell about $100 through Robinhood Chain pools right now, before fees. Bps show the gap to the real share's price. Click a stock for history, depth, issuer facts and corporate actions.</p></section>`;
  loadBoard();
  boardTimer = setInterval(loadBoard, 60_000);
}

async function loadBoard() {
  try {
    const b = await api('/v1/board');
    if (!$('board-body')) return;
    $('board-asof').textContent = `updated ${new Date(b.asOf).toLocaleTimeString()}`;
    const cell = (l: Json | undefined, sideKey: 'buy' | 'sell') => {
      if (!l) return '<td class="na">—</td>';
      if (l.unavailable) return `<td class="na" title="${esc(l.unavailable)}">n/a</td>`;
      const px = sideKey === 'buy' ? l.buyPerShare : l.sellPerShare;
      const d = sideKey === 'buy' ? l.buyVsRefBps : l.sellVsRefBps;
      return `<td>${money(px)}<br><span class="${cls(d)}">${bps(d)}</span></td>`;
    };
    $('board-body').innerHTML = b.rows.map((r: Json) => {
      if (r.error) return `<tr data-t="${esc(r.ticker)}"><td class="tkc"><b>${esc(r.ticker)}</b><span>${esc(r.name)}</span></td><td colspan="6" class="na">unavailable right now</td></tr>`;
      const rh = r.listings.find((l: Json) => l.issuer === 'robinhood');
      const on = r.listings.find((l: Json) => l.issuer === 'ondo');
      return `<tr data-t="${esc(r.ticker)}">
        <td class="tkc"><b>${esc(r.ticker)}</b><span>${esc(r.name)}</span></td>
        <td>${r.reference ? money(r.reference.mid) : '<span class="na">—</span>'}</td>
        ${cell(rh, 'buy')}${cell(rh, 'sell')}${cell(on, 'buy')}${cell(on, 'sell')}
        <td class="${cls(r.crossIssuerBuyGapBps)}">${r.crossIssuerBuyGapBps === null ? '<span class="na">one issuer</span>' : `${r.crossIssuerBuyGapBps} bps`}</td>
      </tr>`;
    }).join('');
    document.querySelectorAll<HTMLElement>('#board-body tr[data-t]').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/t/${tr.dataset.t}`; }));
    renderMovers(b);
  } catch (e: any) {
    if ($('board-body')) $('board-body').innerHTML = `<tr><td colspan="7" class="na">Board unavailable: ${esc(e.message)}</td></tr>`;
  }
}

function renderMovers(b: Json) {
  const toks = b.rows.flatMap((r: Json) => (r.listings ?? []).filter((l: Json) => !l.unavailable && typeof l.buyVsRefBps === 'number').map((l: Json) => ({ ...l, ticker: r.ticker })));
  const far = [...toks].sort((x, y) => Math.abs(y.buyVsRefBps) - Math.abs(x.buyVsRefBps))[0];
  const gaps = b.rows.filter((r: Json) => typeof r.crossIssuerBuyGapBps === 'number');
  const gap = [...gaps].sort((x: Json, y: Json) => y.crossIssuerBuyGapBps - x.crossIssuerBuyGapBps)[0];
  const tight = [...toks].filter((t) => typeof t.spreadBps === 'number').sort((x, y) => x.spreadBps - y.spreadBps)[0];
  const two = gaps.length;
  const s = marketSession();
  $('movers').innerHTML = [
    far && `<a class="mover" href="#/t/${esc(far.ticker)}"><div class="k">Furthest from the real share</div><div class="v">${esc(far.symbol)} ${bps(far.buyVsRefBps)}</div><div class="d">${money(far.buyPerShare)} vs ${esc(far.ticker)} real share</div></a>`,
    gap && `<a class="mover" href="#/t/${esc(gap.ticker)}"><div class="k">Widest gap between issuers</div><div class="v">${esc(gap.ticker)} ${gap.crossIssuerBuyGapBps} bps</div><div class="d">same stock, different token</div></a>`,
    tight && `<a class="mover" href="#/t/${esc(tight.ticker)}"><div class="k">Tightest market</div><div class="v">${esc(tight.symbol)} ${tight.spreadBps} bps</div><div class="d">buy/sell spread at $100</div></a>`,
    `<div class="mover"><div class="k">Coverage</div><div class="v">${b.rows.length} stocks</div><div class="d">${two} with two issuers · ${esc(s.key === 'regular' ? 'market open' : 'market closed')}</div></div>`,
  ].filter(Boolean).join('');
}

// =====================================================================================
// Ticker page
// =====================================================================================
function viewTicker(ticker: string) {
  const t = assets.tickers.find((x: Json) => x.ticker === ticker);
  if (!t) { $('view').innerHTML = `<div class="card">Unknown stock ${esc(ticker)}. <a href="#/">Back to the board</a></div>`; return; }
  currentTicker = ticker;
  side = 'buy';
  $('view').innerHTML = `
    <a class="crumb" href="#/">← Board</a>
    <div class="page-head"><div>
      <h1>${esc(t.ticker)} <span class="na" style="font-weight:400">${esc(t.name)}</span></h1>
      <p class="sub" id="t-sub">ISIN ${esc(t.isin)} · ${t.listings.length} token${t.listings.length > 1 ? 's' : ''} on Robinhood Chain</p>
    </div><span class="ref" id="t-ref"></span></div>

    <div class="section-title">The tokens</div>
    <div class="issuers" id="passports"><div class="card na">Reading issuer contracts…</div></div>

    <div class="section-title">${isTrade() ? 'Compare and trade' : 'Compare at your size'}</div>
    <section class="card form">
      <div class="seg" role="tablist">
        <button class="seg-btn active" data-side="buy" role="tab">Buy</button>
        <button class="seg-btn" data-side="sell" role="tab">Sell</button>
      </div>
      <label class="field"><span id="amount-label">Spend (USD)</span><input id="amount" inputmode="decimal" autocomplete="off" value="250" /></label>
      <label class="field small"><span>Slippage</span><select id="slippage"><option value="30">0.30%</option><option value="50" selected>0.50%</option><option value="100">1.00%</option></select></label>
      <span></span>
      <button id="compare" class="btn primary">Compare</button>
      <p class="hint" id="balances"></p>
    </section>
    <section id="results" class="results" hidden>
      <div class="ref" id="ref"></div><div id="routes"></div><div id="refusals"></div>
      <details class="disclosures"><summary>What you are comparing</summary><ul id="disclosures"></ul></details>
    </section>
    <section id="flow" class="card flow" hidden>
      <h2 id="flow-title">Trade</h2><ol id="steps" class="steps"></ol><div id="flow-msg" class="msg"></div>
      <div class="flow-actions"><button id="flow-go" class="btn primary">Continue</button><button id="flow-cancel" class="btn ghost">Cancel</button></div>
    </section>
    <section id="receipt" class="card receipt" hidden></section>

    <div class="section-title">Premium vs the real share over time</div>
    <section class="card">
      <div class="seg small" id="range"><button class="seg-btn active" data-days="1">24h</button><button class="seg-btn" data-days="7">7d</button><button class="seg-btn" data-days="30">30d</button></div>
      <div id="chart" class="chart"></div><div id="stats" class="stats"></div>
    </section>

    <div class="two">
      <div><div class="section-title">Depth: price per share by size</div><section class="card" id="depth"><span class="na">Quoting each size on chain…</span></section></div>
      <div><div class="section-title">Corporate actions</div><section class="card" id="t-actions"><span class="na">Loading…</span></section></div>
    </div>`;

  document.querySelectorAll<HTMLButtonElement>('.form .seg-btn').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.form .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    side = b.dataset.side as 'buy' | 'sell';
    $('amount-label').textContent = side === 'buy' ? 'Spend (USD)' : 'Sell (shares)';
    $<HTMLInputElement>('amount').value = side === 'buy' ? '250' : '0.5';
  }));
  $('compare').addEventListener('click', compare);
  $('flow-cancel').addEventListener('click', () => { flow = null; $('flow').hidden = true; });
  $('flow-go').addEventListener('click', () => flow && runSteps([]).catch(handleError));
  document.querySelectorAll<HTMLButtonElement>('#range .seg-btn').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('#range .seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    detailDays = Number(b.dataset.days);
    loadHistory(ticker);
  }));
  if (account) refreshBalances();
  detailDays = 1;
  loadPassports(ticker);
  loadHistory(ticker);
  loadDepth(ticker);
  loadTickerActions(ticker);
}

async function loadPassports(ticker: string) {
  try {
    const r = await api(`/v1/tickers/${ticker}/passports`);
    if (currentTicker !== ticker) return;
    $('passports').innerHTML = (r.passports as Json[]).map((p) => passportCard(p)).join('');
    if (r.reference) $('t-ref').textContent = `real share ${money(r.reference.mid)} (Robinhood, ${r.reference.staleSeconds}s old)`;
  } catch (e: any) {
    $('passports').innerHTML = `<div class="card na">Issuer facts unavailable: ${esc(e.message)}</div>`;
  }
}

function passportCard(p: Json): string {
  const l = p.listing ?? {};
  const iss = p.issuer ?? {};
  const conv = p.conversion ?? {};
  const ctl = p.controls ?? {};
  const fact = (topic: string) => (iss.facts ?? []).find((f: Json) => f.topic === topic)?.text;
  const link = (a: Json) => (a?.address ? `<a href="${esc(a.explorer)}" target="_blank" rel="noopener">${esc(shortAddr(a.address))}</a>` : '—');
  const rows: [string, string][] = [];
  if (conv.sharesPerToken) rows.push(['Shares per token', `${esc(Number(conv.sharesPerToken).toFixed(6))}${conv.pending ? ' <span class="badge upcoming">change pending</span>' : ''}${conv.paused ? ' <span class="badge upcoming">paused</span>' : ''}`]);
  else if (conv.unavailable) rows.push(['Shares per token', `<span class="na">${esc(conv.unavailable)}</span>`]);
  if (iss.tokenModel?.text) rows.push(['Dividends &amp; splits', esc(iss.tokenModel.text)]);
  if (fact('mint_redeem')) rows.push(['Mint / redeem', esc(fact('mint_redeem'))]);
  if (ctl.totalSupply?.tokens) rows.push(['Tokens on chain', esc(Number(ctl.totalSupply.tokens).toLocaleString(undefined, { maximumFractionDigits: 2 }))]);
  if (ctl.issuer === 'robinhood') {
    if (ctl.issuerStatus) rows.push(['Issuer status', `${esc(String(ctl.issuerStatus).replace('ASSET_STATUS_', '').toLowerCase())}${ctl.tradableNow === false ? ' · issuer session closed' : ''}`]);
    if (ctl.chainlink?.feed) rows.push(['Chainlink feed', `${link(ctl.chainlink.feed)}${ctl.chainlink.latest ? ` · ${money(ctl.chainlink.latest.price)} per token` : ''}`]);
  } else if (ctl.issuer === 'ondo') {
    if (ctl.compliance) rows.push(['Transfer checks', `compliance contract ${link(ctl.compliance)}`]);
    if (ctl.tokenPauseManager) rows.push(['Pause manager', link(ctl.tokenPauseManager)]);
  }
  const regions = p.restrictedRegions?.countries ?? [];
  if (regions.length) rows.push(['Issuer restricts', esc(regions.join(', '))]);
  rows.push(['Contract', `<a href="${esc(l.explorer)}" target="_blank" rel="noopener">${esc(shortAddr(l.address))}</a>`]);
  if (p.routes?.length) rows.push(['Kerb routes via', esc(p.routes.map((r: Json) => r.label).join(' · '))]);
  const docs = (iss.docs ?? []).map((d: Json) => d.url).filter(Boolean);
  return `<section class="card passport">
    <h3>${esc(l.symbol)}</h3>
    <div class="who">${l.issuer === 'robinhood' ? 'Robinhood Stock Token' : 'Ondo Global Markets token'}</div>
    <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
    <p class="note">${esc(iss.rightsNote ?? 'A token is not a share; holder rights follow the issuer terms.')}${docs.length ? ` Sources: ${docs.slice(0, 2).map((u: string) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname)}</a>`).join(', ')}` : ''}</p>
  </section>`;
}

async function loadTickerActions(ticker: string) {
  try {
    const r = await api(`/v1/corporate-actions?ticker=${ticker}&limit=8`);
    if (currentTicker !== ticker) return;
    $('t-actions').innerHTML = r.events.length ? `<div class="events">${r.events.map(eventRow).join('')}</div>` : '<span class="na">No recent or upcoming corporate actions.</span>';
  } catch (e: any) {
    $('t-actions').innerHTML = `<span class="na">Unavailable: ${esc(e.message)}</span>`;
  }
}

// ---------- compare / quotes
async function compare() {
  const btn = $<HTMLButtonElement>('compare');
  btn.disabled = true; btn.textContent = 'Quoting…';
  try {
    const q = new URLSearchParams({ ticker: currentTicker!, side, amount: $<HTMLInputElement>('amount').value.trim(), slippageBps: $<HTMLSelectElement>('slippage').value });
    lastQuote = await api(`/v1/quote?${q}`);
    renderQuote(lastQuote);
  } catch (e: any) {
    $('results').hidden = false;
    $('routes').innerHTML = `<div class="refusal">${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false; btn.textContent = 'Compare';
  }
}

function renderQuote(q: Json) {
  $('results').hidden = false;
  const ref = q.reference;
  $('ref').textContent = ref
    ? `Real share ${money(ref.bid)} / ${money(ref.ask)} (Robinhood, ${ref.staleSeconds}s old) · quote valid 30s`
    : 'No reference price available right now; gaps to the real share are not shown.';
  const best = q.routes[0]?.routeId;
  $('routes').innerHTML = q.routes.map((r: Json) => {
    const main = q.side === 'buy'
      ? `<div><div class="k">You get</div><div class="v">${esc(r.expectedShares)} sh</div><div class="k">min ${esc(r.minShares)}</div></div>`
      : `<div><div class="k">You get</div><div class="v">${money(r.expectedNetUsd)}</div><div class="k">min ${money(r.minNetUsd)}</div></div>`;
    const tags = [r.routeId === best ? '<span class="tag best">best net</span>' : '', ...r.flags.map((f: string) => `<span class="tag warn">${esc(FLAG_TEXT[f] ?? f)}</span>`)].join('');
    return `<div class="route ${r.routeId === best ? 'best' : ''}">
      <div><div class="sym">${esc(r.symbol)}</div><div class="iss">${r.issuer === 'robinhood' ? 'Robinhood Stock Token' : 'Ondo Global Markets token'} · ${esc(r.routeLabel)}</div>${tags}</div>
      ${main}
      <div><div class="k">Price / share</div><div class="v">${money(r.execPricePerShare)}</div><div class="k">all-in ${money(r.allInPricePerShare)}</div></div>
      <div><div class="k">vs real share</div><div class="v">${bps(r.premiumBps)}</div><div class="k">${isTrade() ? `fee ${money(r.kerbFee.usd)} · ` : ''}gas ${money(r.gas.usd, 3)}</div></div>
      <div class="act">${isTrade() ? `<button class="btn ${r.routeId === best ? 'primary' : 'ghost'}" data-route="${esc(r.routeId)}">${q.side === 'buy' ? 'Buy' : 'Sell'} ${esc(r.symbol)}</button>` : ''}</div>
    </div>`;
  }).join('') || '<div class="refusal">No route right now.</div>';
  $('refusals').innerHTML = q.refusals.map((f: Json) => `<div class="refusal">${esc(f.symbol)}: ${esc(f.detail)}</div>`).join('');
  $('disclosures').innerHTML = q.disclosures.map((d: string) => `<li>${esc(d)}</li>`).join('');
  document.querySelectorAll<HTMLButtonElement>('[data-route]').forEach((b) => b.addEventListener('click', () => startTrade(b.dataset.route!)));
}

// ---------- history / stats / depth
const COLORS = ['var(--accent)', '#c2702a', '#5b6fd6', '#b0456e'];

async function loadHistory(ticker: string) {
  const from = new Date(Date.now() - detailDays * 86_400_000).toISOString();
  $('chart').innerHTML = '<div class="empty">Loading…</div>';
  try {
    const [h, s] = await Promise.all([
      api(`/v1/history/${ticker}?from=${encodeURIComponent(from)}&interval=${detailDays <= 1 ? '1m' : '1h'}`),
      api(`/v1/history/${ticker}/stats?days=${Math.max(detailDays, 1)}`),
    ]);
    if (currentTicker !== ticker) return;
    $('chart').innerHTML = renderChart(h);
    $('stats').innerHTML = renderStats(s);
  } catch (e: any) {
    $('chart').innerHTML = `<div class="empty">History unavailable: ${esc(e.message)}</div>`;
    $('stats').innerHTML = '';
  }
}

function renderChart(h: Json): string {
  const pts = h.points ?? [];
  const symbols: string[] = [...new Set<string>(pts.flatMap((p: Json) => p.listings.map((l: Json) => l.symbol)))];
  if (pts.length < 2 || !symbols.length) return '<div class="empty">Not enough history yet. Kerb records every token once a minute, around the clock; this fills in quickly.</div>';
  const W = 900, H = 220, PAD = 34;
  const ts = pts.map((p: Json) => Date.parse(p.t));
  const t0 = Math.min(...ts), t1 = Math.max(...ts);
  const vals = pts.flatMap((p: Json) => p.listings.map((l: Json) => l.buyVsRefBps).filter((v: unknown) => typeof v === 'number')) as number[];
  const lim = Math.max(10, ...vals.map(Math.abs)) * 1.1;
  const x = (t: number) => PAD + ((t - t0) / Math.max(1, t1 - t0)) * (W - PAD - 8);
  const y = (v: number) => H / 2 - (v / lim) * (H / 2 - 14);
  const shades = pts.filter((p: Json) => p.session !== 'regular').map((p: Json) => `<rect x="${x(Date.parse(p.t)) - 1}" y="0" width="3" height="${H}" fill="var(--line)" opacity="${p.session === 'weekend' ? '.7' : '.35'}"/>`).join('');
  const lines = symbols.map((sym, i) => {
    const d = pts.map((p: Json) => { const l = p.listings.find((q: Json) => q.symbol === sym); return l && typeof l.buyVsRefBps === 'number' ? `${x(Date.parse(p.t)).toFixed(1)},${y(l.buyVsRefBps).toFixed(1)}` : null; }).filter(Boolean).join(' ');
    return `<polyline fill="none" stroke="${COLORS[i % COLORS.length]}" stroke-width="1.6" points="${d}"/>`;
  }).join('');
  const axis = `<line x1="${PAD}" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="var(--muted)" stroke-dasharray="3 3" stroke-width=".8"/>
    <text x="2" y="${y(lim * 0.9) + 4}" font-size="10" fill="var(--muted)">+${Math.round(lim * 0.9)}</text>
    <text x="2" y="${y(0) + 4}" font-size="10" fill="var(--muted)">0</text>
    <text x="2" y="${y(-lim * 0.9) + 4}" font-size="10" fill="var(--muted)">−${Math.round(lim * 0.9)}</text>`;
  const legend = symbols.map((s, i) => `<span><i style="background:${COLORS[i % COLORS.length]}"></i>${esc(s)} buy price vs real share (bps)</span>`).join('') + '<span><i style="background:var(--line)"></i>market closed</span>';
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Premium history">${shades}${axis}${lines}</svg><div class="legend">${legend}</div>`;
}

const fmtB = (v: unknown, sign = true) => (typeof v === 'number' ? `${sign && v > 0 ? '+' : ''}${v} bps` : '—');
function renderStats(s: Json): string {
  const rows: string[] = [];
  const label: Record<string, string> = { regular: 'market open', off_hours: 'after hours', weekend: 'weekend' };
  for (const l of s.symbols ?? []) for (const session of ['regular', 'off_hours', 'weekend']) {
    const st = l.sessions?.[session];
    if (!st?.samples) continue;
    rows.push(`<tr><td>${esc(l.symbol)}</td><td>${label[session]}</td><td>${esc(st.samples)}</td><td>${fmtB(st.buyVsRefBps?.avg)}</td><td>${fmtB(st.buyVsRefBps?.max)}</td><td>${fmtB(st.sellVsRefBps?.min)}</td><td>${fmtB(st.avgSpreadBps, false)}</td></tr>`);
  }
  if (!rows.length) return '';
  return `<div class="table-wrap"><table><thead><tr><th>Token</th><th>Session</th><th>Samples</th><th>Avg buy vs real</th><th>Worst buy</th><th>Worst sell</th><th>Avg spread</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
}

async function loadDepth(ticker: string) {
  try {
    const d = await api(`/v1/depth/${ticker}`);
    if (currentTicker !== ticker) return;
    const head = `<tr><th>Token</th>${d.sizesUsd.map((u: string) => `<th>Buy $${Number(u).toLocaleString()}</th>`).join('')}${d.sizesUsd.map((u: string) => `<th>Sell $${Number(u).toLocaleString()}</th>`).join('')}</tr>`;
    const body = d.listings.map((l: Json) => l.unavailable
      ? `<tr><td>${esc(l.symbol)}</td><td class="na" colspan="${d.sizesUsd.length * 2}">${esc(l.unavailable)}</td></tr>`
      : `<tr><td>${esc(l.symbol)}</td>${l.levels.map((lv: Json) => `<td>${lv.buyPerShare ? `${money(lv.buyPerShare)}<br><span class="na">${fmtB(lv.buyVsRefBps)}</span>` : '<span class="na">no fill</span>'}</td>`).join('')}${l.levels.map((lv: Json) => `<td>${lv.sellPerShare ? `${money(lv.sellPerShare)}<br><span class="na">${fmtB(lv.sellVsRefBps)}</span>` : '<span class="na">no fill</span>'}</td>`).join('')}</tr>`).join('');
    $('depth').innerHTML = `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div><p class="ref">Price per real share through the best pool route at each size, before fees and gas. "No fill" means the pools can't take that size.</p>`;
    if (d.reference && !$('t-ref').textContent) $('t-ref').textContent = `real share ${money(d.reference.mid)}`;
  } catch (e: any) {
    $('depth').innerHTML = `<span class="na">Depth unavailable: ${esc(e.message)}</span>`;
  }
}

// =====================================================================================
// Corporate actions
// =====================================================================================
const KIND: Record<string, string> = {
  cash_dividend: 'Cash dividend', stock_split: 'Stock split', reverse_split: 'Reverse split',
  multiplier_change: 'Multiplier change', shares_per_token_change: 'Shares-per-token change', other: 'Corporate action',
};
function eventRow(e: Json): string {
  const amt = e.details?.rate ?? e.details?.cashDividend?.rate;
  const title = `${KIND[e.kind] ?? e.kind}${amt ? ` $${esc(amt)}/share` : ''}`;
  const chg = e.details?.from && e.details?.to ? ` · ${esc(Number(e.details.from).toFixed(6))} → ${esc(Number(e.details.to).toFixed(6))}` : '';
  return `<div class="event">
    <div class="when">${e.date ? esc(new Date(e.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', ...(/^\d{4}-\d{2}-\d{2}$/.test(e.date) ? { timeZone: 'UTC' } : {}) })) : '—'}<br><span class="badge ${e.status === 'upcoming' || e.status === 'in_progress' ? 'upcoming' : ''}">${esc(String(e.status).replace('_', ' '))}</span></div>
    <div><div class="what"><a href="#/t/${esc(e.ticker)}">${esc(e.symbol ?? e.ticker)}</a> · ${title}${chg}</div><div class="why">${esc(e.explanation)}</div></div>
  </div>`;
}

async function viewActions() {
  currentTicker = null;
  $('view').innerHTML = `
    <div class="page-head"><div><h1>Corporate actions</h1>
      <p class="sub">Dividends and splits reach token holders differently by issuer. Robinhood keeps balances fixed and raises each token's multiplier. Ondo keeps balances fixed and raises shares-per-token. Kerb lists upcoming actions and the changes it has observed on-chain.</p></div></div>
    <div class="events" id="all-actions"><div class="card na">Loading…</div></div>`;
  try {
    const r = await api('/v1/corporate-actions?limit=100');
    $('all-actions').innerHTML = r.events.length ? r.events.map(eventRow).join('') : '<div class="card na">No corporate actions for the covered stocks right now.</div>';
    if (r.warnings?.length) $('all-actions').insertAdjacentHTML('afterbegin', `<div class="banner">${esc(r.warnings.join(' '))}</div>`);
  } catch (e: any) {
    $('all-actions').innerHTML = `<div class="card na">Unavailable: ${esc(e.message)}</div>`;
  }
}

// =====================================================================================
// Developers
// =====================================================================================
function viewDevelopers() {
  currentTicker = null;
  const origin = location.origin;
  const endpoints: [string, string][] = [
    ['GET /v1/board', 'Every ticker × issuer: price per real share to buy/sell ~$100, gap to the real share, spread'],
    ['GET /v1/quote?ticker=&side=&amount=', 'Ranked routes for a size (buy: USD, sell: shares), with refusals and reasons'],
    ['GET /v1/depth/:ticker', 'Price per share at $100 / $1k / $10k per issuer'],
    ['GET /v1/history/:ticker', 'Premium vs the real share over time (from, to, interval)'],
    ['GET /v1/history/:ticker/stats', 'Average and worst gaps by session: market open, after hours, weekend'],
    ['GET /v1/tickers/:ticker/passports', 'Token facts: issuer model, live shares-per-token, supply, controls, restrictions'],
    ['GET /v1/corporate-actions', 'Dividends, splits and observed multiplier / shares-per-token changes (ticker, since, limit)'],
    ['GET /v1/assets', 'Covered tickers and their issuer tokens'],
  ];
  $('view').innerHTML = `
    <div class="page-head"><div><h1>API &amp; MCP</h1>
      <p class="sub">Everything on this site is available to code and AI agents. No key or account is needed. Prices are per real share and normalized across issuers. Rate-limited per IP; information only.</p></div></div>
    <section class="card dev">
      <h2>MCP server for AI agents</h2>
      <p>Add Kerb to any MCP client as a Streamable HTTP server. No OAuth, no key.</p>
      <pre>${esc(origin)}/mcp</pre>
      <p>For example, in Claude Code:</p>
      <pre>claude mcp add --transport http kerb ${esc(origin)}/mcp</pre>
      <p>Tools: <code>kerb_board</code>, <code>kerb_best_price</code>, <code>kerb_depth</code>, <code>kerb_premium_history</code>, <code>kerb_premium_stats</code>, <code>kerb_resolve_ticker</code>, <code>kerb_list_assets</code>, <code>kerb_passport</code>, <code>kerb_corporate_actions</code>. Ask it, for example: "Which TSLA token is cheapest per real share for $1,000, and how far did it drift last weekend?"</p>
    </section>
    <section class="card dev">
      <h2>REST</h2>
      <div class="table-wrap"><table class="grid"><tbody>${endpoints.map(([e, d]) => `<tr style="cursor:default"><td>${esc(e)}</td><td style="text-align:left;white-space:normal">${esc(d)}</td></tr>`).join('')}</tbody></table></div>
      <pre>curl ${esc(origin)}/v1/board
curl "${esc(origin)}/v1/quote?ticker=TSLA&amp;side=buy&amp;amount=1000"</pre>
    </section>`;
}

// =====================================================================================
// Wallet + trade flow (trade mode only)
// =====================================================================================
const chain = () => defineChain({ id: config.chainId, name: config.chainName, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [config.rpcUrl] } } });
const pub = () => createPublicClient({ chain: chain(), transport: http(config.rpcUrl) });

async function connect() {
  const eth = (window as any).ethereum;
  if (!eth) return banner('No browser wallet found. Install a wallet that supports Robinhood Chain.', true);
  const [addr] = await eth.request({ method: 'eth_requestAccounts' });
  account = addr as Address;
  wallet = createWalletClient({ account, chain: chain(), transport: custom(eth) });
  await ensureChain(eth);
  $('connect').textContent = `${account.slice(0, 6)}…${account.slice(-4)}`;
  eth.on?.('accountsChanged', () => location.reload());
  eth.on?.('chainChanged', () => location.reload());
  await refreshBalances();
  if (config.testerMode) {
    const el = await api(`/v1/eligibility?wallet=${account}`).catch(() => null);
    if (!el) return;
    if (!el.testerApproved) banner('This wallet is not on the test list, so it cannot trade. Send its address to the Kerb team.', true);
    else if (!el.canTrade) banner(el.paused ? 'Trading is paused by the operator.' : !el.routingEnabled ? 'Trading is switched off right now.' : 'Trading is not enabled for your registered region yet.', true);
    else banner(`Test wallet approved (region ${el.country}). Keep trades small.`);
  }
}
async function ensureChain(eth: Json) {
  const hex = `0x${config.chainId.toString(16)}`;
  try { await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] }); }
  catch (e: any) {
    if (e?.code === 4902) await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: config.chainName, rpcUrls: [config.rpcUrl], nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 } }] });
    else throw e;
  }
}
async function refreshBalances() {
  if (!account || !$('balances')) return;
  const erc20 = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;
  const c = pub();
  const [eth, usdg] = await Promise.all([c.getBalance({ address: account }), c.readContract({ address: config.paymentToken.address, abi: erc20, functionName: 'balanceOf', args: [account] })]);
  $('balances').textContent = `Wallet: ${Number(formatUnits(usdg, 6)).toFixed(2)} USDG · ${Number(formatUnits(eth, 18)).toFixed(5)} ETH for gas`;
}

const STEP_LABEL: Record<string, string> = { attest: 'Sign region declaration', approve: 'Approve exact amount for Permit2', permit: 'Sign Permit2 spending message', swap: 'Sign and send the swap', confirm: 'Wait for confirmation and receipt' };
function renderSteps(active: string, done: string[]) {
  $('steps').innerHTML = ['attest', 'approve', 'permit', 'swap', 'confirm'].map((s) => `<li class="${done.includes(s) ? 'done' : s === active ? 'now' : ''}">${STEP_LABEL[s]}</li>`).join('');
}
function msg(t: string, bad = false) { const m = $('flow-msg'); if (!m) return; m.textContent = t; m.className = `msg${bad ? ' bad' : ''}`; }

async function getAttestation(): Promise<Json> {
  const key = `kerb.attest.${account}`;
  try {
    const cached = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (cached && Number(cached.message.expiresAt) * 1000 > Date.now() + 60_000 && cached.message.rulesVersion === config.rulesVersion) return cached;
  } catch { /* storage unavailable */ }
  const td = await api('/v1/attestation/typed-data', { method: 'POST', body: JSON.stringify({ wallet: account }) });
  const message = { ...td.message, issuedAt: BigInt(td.message.issuedAt), expiresAt: BigInt(td.message.expiresAt) };
  const ok = confirm(`Kerb is not offered to US persons or in excluded regions.\n\nYour region: ${td.message.country}.\n\nSign a declaration in your wallet that you are not a US person and not in an excluded jurisdiction?`);
  if (!ok) throw Object.assign(new Error('Declaration not signed. Trading needs it.'), { code: 'USER_DECLINED' });
  const signature = await wallet!.signTypedData({ account: account!, domain: td.domain, types: td.types, primaryType: td.primaryType, message });
  const att = { message: { ...td.message }, signature };
  try { localStorage.setItem(key, JSON.stringify(att)); } catch { /* ignore */ }
  return att;
}

async function startTrade(routeId: string) {
  if (!account) await connect();
  if (!account) return;
  const quote = lastQuote;
  const route = quote.routes.find((r: Json) => r.routeId === routeId);
  $('flow').hidden = false; $('receipt').hidden = true;
  $('flow-title').textContent = `${quote.side === 'buy' ? 'Buy' : 'Sell'} ${route.symbol} · ${route.routeLabel}`;
  const done: string[] = [];
  renderSteps('attest', done);
  msg('');
  try {
    const attestation = await getAttestation();
    done.push('attest');
    if (Date.parse(quote.expiresAt) < Date.now()) throw Object.assign(new Error('Quote expired. Compare again for a fresh price.'), { code: 'QUOTE_EXPIRED' });
    const b = await api('/v1/build', { method: 'POST', body: JSON.stringify({ quoteId: quote.quoteId, routeId, wallet: account, attestation }) });
    flow = { buildId: b.buildId, steps: b.steps, attestation, quote, route };
    await runSteps(done);
  } catch (e) { handleError(e); }
}

async function runSteps(done: string[]) {
  while (flow && flow.steps.length) {
    const step = flow.steps[0];
    renderSteps(step.kind, done);
    if (step.kind === 'approve') {
      msg("Approve in your wallet. The approval is capped at this trade's amount.");
      const hash = await wallet!.sendTransaction({ account: account!, chain: chain(), to: step.tx.to, data: step.tx.data, value: 0n });
      msg(`Approval sent: ${hash}\nWaiting for confirmation…`);
      const r = await pub().waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (r.status !== 'success') throw new Error('Approval reverted on chain.');
      done.push('approve');
      flow.steps = (await api(`/v1/build/${flow.buildId}/refresh`, { method: 'POST', body: '{}' })).steps;
    } else if (step.kind === 'permit') {
      msg('Sign the Permit2 message (no gas).');
      const td = step.typedData;
      const message = { ...td.message, details: { ...td.message.details, amount: BigInt(td.message.details.amount) }, sigDeadline: BigInt(td.message.sigDeadline) };
      const permitSignature = await wallet!.signTypedData({ account: account!, domain: td.domain, types: td.types, primaryType: td.primaryType, message });
      done.push('permit');
      flow.steps = (await api(`/v1/build/${flow.buildId}/finalize`, { method: 'POST', body: JSON.stringify({ permitSignature, attestation: flow.attestation }) })).steps;
    } else if (step.kind === 'swap') {
      const r = flow.route;
      msg(`Review in your wallet.\nPaying: ${flow.quote.side === 'buy' ? money(flow.quote.amount) + ' USDG' : flow.quote.amount + ' shares of ' + r.symbol}\nMinimum received: ${flow.quote.side === 'buy' ? r.minShares + ' shares' : money(r.minNetUsd) + ' USDG'}\nKerb fee: ${money(r.kerbFee.usd)} · est. gas ${money(r.gas.usd, 3)}`);
      const hash = await wallet!.sendTransaction({ account: account!, chain: chain(), to: step.tx.to, data: step.tx.data, value: 0n, gas: step.tx.gas ? BigInt(step.tx.gas) : undefined });
      done.push('swap');
      renderSteps('confirm', done);
      msg(`Swap sent: ${hash}\nWaiting for confirmation. Submitted is not settled; Kerb waits for the chain.`);
      await api(`/v1/build/${flow.buildId}/submission`, { method: 'POST', body: JSON.stringify({ txHash: hash }) });
      const id = flow.buildId;
      pub().waitForTransactionReceipt({
        hash, timeout: 30 * 60_000,
        onReplaced: (rr) => {
          if (rr.reason === 'repriced') api(`/v1/build/${id}/submission`, { method: 'POST', body: JSON.stringify({ txHash: rr.transaction.hash }) }).catch(() => {});
          else msg('Your wallet cancelled or replaced this swap with a different transaction. Nothing was traded through Kerb.', true);
        },
      }).catch(() => { /* server-side tracking continues */ });
      flow.steps = [];
      await pollSettlement(id, done);
    } else {
      throw new Error(`unknown step ${step.kind}`);
    }
  }
}

async function pollSettlement(buildId: string, done: string[]) {
  const started = Date.now();
  while (Date.now() - started < 15 * 60_000) {
    const s = await api(`/v1/build/${buildId}`);
    const sub = s.submissions[s.submissions.length - 1];
    if (s.receipt) { done.push('confirm'); renderSteps('', done); showReceipt(s.receipt); await refreshBalances(); return; }
    const live = s.submissions.filter((x: Json) => !['replaced', 'dropped', 'rejected'].includes(x.status));
    if (sub && !live.length) { msg(`Not settled: ${sub.detail}. Nothing is retried automatically; compare again if you want a new trade.`, true); return; }
    msg(`Status: ${sub?.status ?? 'reported'} · waiting for the chain…`);
    await new Promise((r) => setTimeout(r, 2_000));
  }
  msg('Still pending after 15 minutes. Check your wallet; Kerb keeps tracking it and the receipt will appear when it settles.', true);
}

function showReceipt(rc: Json) {
  const b = rc.body;
  const el = $('receipt');
  el.hidden = false;
  el.innerHTML = `<h2>${b.status === 'settled' ? 'Settled' : b.status === 'reverted' ? 'Reverted (no tokens moved)' : 'Settled with a discrepancy'}</h2>
  <dl>
    <dt>Transaction</dt><dd>${esc(b.txHash)} (block ${esc(b.blockNumber)})</dd>
    <dt>Token</dt><dd>${esc(b.listing.symbol)} · ${esc(b.issuer)}</dd>
    <dt>Underlying shares</dt><dd>${esc(b.underlyingShares)}</dd>
    <dt>USDG</dt><dd>${esc(b.usdg)}</dd>
    <dt>Kerb fee</dt><dd>${esc(Number(b.fee.amount) / 1e6)} USDG (${esc(b.fee.bps)} bps)</dd>
    <dt>Signed minimum</dt><dd>${esc(b.quoted.minOut)} raw</dd>
    <dt>Received</dt><dd>${esc(b.actual?.amountOut ?? '—')} raw</dd>
    ${b.actual?.issues?.length ? `<dt>Issues</dt><dd>${esc(b.actual.issues.join('; '))}</dd>` : ''}
    <dt>Receipt id</dt><dd>${esc(rc.id)}</dd><dt>Signed by</dt><dd>${esc(rc.signer)}</dd><dt>Body hash</dt><dd>${esc(rc.bodyHash)}</dd>
  </dl>`;
  $('flow').hidden = true;
  msg('');
}

function handleError(e: any) {
  const rejected = e?.code === 4001 || /User rejected|denied/i.test(e?.message ?? '');
  if (rejected) return msg('You rejected the request in your wallet. Nothing was sent.', true);
  msg(e?.shortMessage ?? e?.message ?? String(e), true);
}

// ---------- boot
async function boot() {
  [config, assets] = await Promise.all([api('/v1/config'), api('/v1/assets')]);
  renderSession();
  setInterval(renderSession, 60_000);
  if (isTrade()) {
    $('connect').hidden = false;
    $('connect').addEventListener('click', () => connect().catch(handleError));
    const el = config.testerMode ? null : await api('/v1/eligibility').catch(() => null);
    if (config.testerMode) banner('Closed test: trading works only for approved test wallets, with real money. Connect your wallet to check.');
    if (el && !el.canTrade) {
      banner(!el.routingEnabled ? 'Comparison only: trading opens after legal sign-off.'
        : el.paused ? 'Trading is paused by the operator.'
        : el.regionExcluded ? 'Trading is not offered in your region.'
        : !el.regionKnown ? 'Your region could not be determined, so trading is unavailable.'
        : 'Trading is not enabled for your region yet.', el.regionExcluded);
    }
  }
  window.addEventListener('hashchange', route);
  route();
}

boot().catch((e) => banner(`Could not load: ${e.message}`, true));
