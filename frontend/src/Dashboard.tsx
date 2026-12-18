import { useEffect, useRef, useState } from 'react';
import { Search, ArrowUpRight, ArrowRight, ArrowLeft, Star, LayoutDashboard, Layers, Receipt, ChevronDown, Info, Download, Menu, X, LoaderCircle } from 'lucide-react';
import { createKerbClient, verifyReceipt, type ApiConfig, type Asset, type Board, type Quote, type Eligibility, type BuildStatusResponse, type SignedReceipt, type PassportsResponse, type PremiumHistory, type Depth, type CorporateActionsResult } from '../../src/client';
import { navigate } from './App';
import { Overview, Watchlist } from './dashboard/Overview';
import { ComparisonAnalysis } from './dashboard/ComparisonAnalysis';
import { TradeDialog } from './dashboard/TradeDialog';
import { ReceiptDetails } from './dashboard/ReceiptDetails';
import { SellBalances } from './dashboard/SellBalances';
import { Dialog } from './components/ui/dialog';
import { type WalletSession } from './wallet';
import { type WalletLifecycle, type WalletView } from './wallet-lifecycle';
import { WalletControl } from './components/WalletControl';
import { AssetLogo, IssuerLogo } from './components/AssetLogo';
import { Brand } from './components/shared';
import { Button } from './components/ui/button';
import { Scene } from './components/motion';
import { readLocal, saveLocal, readTrackedBuilds, updateTrackedBuildLocked, resolveTrackedSend } from './storage';
import { age, boardRow, decimal, errorMessage, exportRecord, findAsset, rawUnits, type TrackedBuild } from './live';
import { MarketContext, PassportFacts } from './dashboard/MarketContext';
import { compactDecimal, eligibilityMessage, issuerName, quoteFailure, quoteFlagMessage, referencePriceLabel, relativeAge, shareEquivalent, type QuoteFailure } from './dashboard/presentation';
import { matchingRoute } from './dashboard/quoteRefresh';

const client = createKerbClient();
const nav = [['', 'Overview', LayoutDashboard], ['/compare', 'Compare', Layers], ['/watchlist', 'Watchlist', Star], ['/receipts', 'Receipts', Receipt]] as const;
type Details = { ticker: string, passports: PassportsResponse | null, history: PremiumHistory | null, depth: Depth | null, actions: CorporateActionsResult | null };
type MaxSell = { wallet: WalletSession; ticker: string; listingId: string; seed: { amount: string; quote: Quote; limited: boolean; refresh: number } | null };
const buildLabels: Record<BuildStatusResponse['build']['status'], string> = {
 awaiting_approval: 'Waiting for token approval',
 awaiting_permit: 'Waiting for wallet authorization',
 ready: 'Ready to send',
 submitted: 'Submitted',
 expired: 'Trade request expired',
};
export type CompareQuoteState = { key: string, refresh: number, value: Quote | null, selectedId: string, loading: boolean, error: QuoteFailure | null, chooseAgain: boolean };
export function quoteForContext(state: CompareQuoteState | null, key: string): Quote | null {
 return state?.key === key ? state.value : null;
}
export function completeCompareQuote(state: CompareQuoteState, key: string, refresh: number, value: Quote): CompareQuoteState {
 if (state.key !== key || state.refresh !== refresh) return state;
 const selected = state.value?.routes.find(route => route.routeId === state.selectedId);
 const match = selected ? matchingRoute(value.routes, selected) : null;
 return { ...state, value, selectedId: state.value ? (match?.routeId || '') : (value.routes[0]?.routeId || ''), loading: false, error: null, chooseAgain: selected ? !match : state.chooseAgain };
}
export function Dashboard({ url, wallet, onWallet, lifecycle, walletView }: { url: string, wallet: WalletSession | null, onWallet: (wallet: WalletSession | null, expected: WalletSession | null) => void, lifecycle: WalletLifecycle, walletView: WalletView }) {
 const query = new URLSearchParams(url.split('?')[1] || '').get('ticker');
 const page = url.split('?')[0].replace('/dashboard', '') || '';
 const [assets, setAssets] = useState<Asset[] | null>(null), [board, setBoard] = useState<Board | null>(null), [config, setConfig] = useState<ApiConfig | null>(null);
 const [catalogError, setCatalogError] = useState(''), [boardError, setBoardError] = useState(''), [configError, setConfigError] = useState('');
 const [boardLoading, setBoardLoading] = useState(true);
 const [search, setSearch] = useState(''), [amount, setAmount] = useState('1'), [side, setSide] = useState<'buy' | 'sell'>('buy');
 const [maxSell, setMaxSell] = useState<MaxSell | null>(null), [balanceRefresh, setBalanceRefresh] = useState(0);
 const [quoteState, setQuoteState] = useState<CompareQuoteState | null>(null), [quoteRefresh, setQuoteRefresh] = useState(0), [refresh, setRefresh] = useState(0);
 const [details, setDetails] = useState<Details | null>(null), [tab, setTab] = useState('Issuers'), [now, setNow] = useState(Date.now());
 const [eligibilityState, setEligibilityState] = useState<{ wallet: WalletSession | null, refresh: number, value: Eligibility | null, error: string } | null>(null);
 const eligibility = eligibilityState && eligibilityState.wallet === wallet && eligibilityState.refresh === refresh ? eligibilityState.value : null, eligibilityError = eligibilityState && eligibilityState.wallet === wallet && eligibilityState.refresh === refresh ? eligibilityState.error : '';
 const [walletOpen, setWalletOpen] = useState(false), [buildOpen, setBuildOpen] = useState(false);
 const [menu, setMenu] = useState(false), [mobile, setMobile] = useState(() => matchMedia('(max-width:700px)').matches), [notice, setNotice] = useState('');
 const sidebarRef = useRef<HTMLElement>(null), sidebarTriggerRef = useRef<HTMLButtonElement>(null);
 const [watch, setWatch] = useState<string[]>(() => readLocal('kerb-watchlist', [], (v): v is string[] => Array.isArray(v) && v.every(t => typeof t === 'string')));
 const [watchOnly, setWatchOnly] = useState(false);
 const [tracked, setTracked] = useState<TrackedBuild[]>(() => { try { return readTrackedBuilds(localStorage) } catch { return [] } });
 const [recordId, setRecordId] = useState(''), [hashInput, setHashInput] = useState(''), [activeId, setActiveId] = useState(''), [record, setRecord] = useState<BuildStatusResponse | null>(null), [receipt, setReceipt] = useState<SignedReceipt | null>(null), [recordError, setRecordError] = useState(''), [recoveryMessage, setRecoveryMessage] = useState(''), [verification, setVerification] = useState<boolean | string | null>(null), [recordLoading, setRecordLoading] = useState(false);
 const [receiptOpen, setReceiptOpen] = useState(false);
 const receiptTriggerRef = useRef<HTMLButtonElement>(null);
 useEffect(() => { setReceiptOpen(false) }, [activeId, refresh]);
 const asset = findAsset(assets || [], query) || (!query ? assets?.[0] : undefined), ticker = asset?.ticker || '';
 const invalidQuery = !!assets && !!query && !asset;
 const sellTarget = side === 'sell' && maxSell && maxSell.wallet === wallet && maxSell.ticker === ticker ? asset?.listings.find(listing => listing.listingId === maxSell.listingId) : undefined;
 const sellSeed = sellTarget ? maxSell?.seed : null;
 const quoteAmount = maxSell && !sellTarget ? '' : amount;
 const quoteKey = `${ticker}|${side}|${quoteAmount}${sellTarget ? `|${sellTarget.listingId}` : ''}`;
 const quote = quoteForContext(quoteState, quoteKey);
 const invalidAmount = !/^\d+(\.\d+)?$/.test(quoteAmount) || !/[1-9]/.test(quoteAmount);
 const quoting = page === '/compare' && !!ticker && !invalidAmount && (!quoteState || quoteState.key !== quoteKey || quoteState.refresh !== quoteRefresh || quoteState.loading);
 const quoteError = quoteState?.key === quoteKey && quoteState.refresh === quoteRefresh ? quoteState.error : null;
 const selectedId = quoteState?.key === quoteKey ? quoteState.selectedId : '';
 const requestRef = useRef({ key: quoteKey, refresh: quoteRefresh, page, wallet }); requestRef.current = { key: quoteKey, refresh: quoteRefresh, page, wallet };
 const selectRoute = (id: string) => setQuoteState(state => state && state.key === quoteKey ? { ...state, selectedId: id, chooseAgain: false } : state);
 const reference = quote?.reference ?? boardRow(board, ticker)?.reference ?? null;
 const selected = quote?.routes.find(r => r.routeId === selectedId) || null;
 const expired = !!quote && (!Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= now);
 const currentDetails = details?.ticker === ticker ? details : null;
 useEffect(() => { let active = true; client.assets().then(v => { if (active) setAssets(v.tickers) }).catch(() => { if (active) setCatalogError('Reload the market to try again.') }); client.board().then(v => { if (active) setBoard(v) }).catch(() => { if (active) setBoardError('Reference prices are temporarily unavailable.') }).finally(() => { if (active) setBoardLoading(false) }); client.config().then(v => { if (active) setConfig(v) }).catch(() => { if (active) setConfigError('Unable to connect. Reload the market to try again.') }); return () => { active = false } }, []);
 useEffect(() => { const sync = () => { try { setTracked(readTrackedBuilds(localStorage)) } catch (e) { setNotice(`Tracked builds unavailable: ${errorMessage(e)}. Do not send until recovery storage is available.`) } }; sync(); const changed = (event: StorageEvent) => { if (event.key === null || event.key === 'kerb-builds-v1') sync(); if (event.key === null || event.key === 'kerb-watchlist') setWatch(readLocal('kerb-watchlist', [], (v): v is string[] => Array.isArray(v) && v.every(t => typeof t === 'string'))) }; window.addEventListener('storage', changed); return () => window.removeEventListener('storage', changed) }, []);
 useEffect(() => { const media = matchMedia('(max-width:700px)'); const change = () => { setMobile(media.matches); if (!media.matches) setMenu(false) }; media.addEventListener('change', change); return () => media.removeEventListener('change', change) }, []);
 useEffect(() => { if (!mobile || !menu) return; const sidebar = sidebarRef.current; if (!sidebar) return; const focusable = () => Array.from(sidebar.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex="0"]')).filter(element => element.getClientRects().length > 0); focusable()[0]?.focus(); const keydown = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setMenu(false); return } if (e.key !== 'Tab') return; const items = focusable(), first = items[0], last = items[items.length - 1]; if (!first) return; if (e.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) { e.preventDefault(); last.focus() } else if (!e.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) { e.preventDefault(); first.focus() } }; const focusin = (e: FocusEvent) => { if (e.target instanceof Node && !sidebar.contains(e.target)) focusable()[0]?.focus() }; document.addEventListener('keydown', keydown); document.addEventListener('focusin', focusin); return () => { document.removeEventListener('keydown', keydown); document.removeEventListener('focusin', focusin); const trigger = sidebarTriggerRef.current; if (trigger?.isConnected && trigger.getClientRects().length) trigger.focus() } }, [mobile, menu]);
 useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, []);
 useEffect(() => { if (query && !page && asset) navigate('/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)) }, [query, page, asset]);
 useEffect(() => { setBuildOpen(false) }, [page, ticker, side, amount]);
 useEffect(() => { if (maxSell && !sellTarget) { setMaxSell(null); setAmount('') } }, [maxSell, sellTarget]);
 useEffect(() => {
  if (page !== '/compare' || !ticker) return;
  const controller = new AbortController(); let active = true;
  if (invalidAmount) { setQuoteState(null); return () => { active = false; controller.abort() } }
  const forTarget = (value: Quote) => sellTarget ? { ...value, routes: value.routes.filter(route => route.listingId === sellTarget.listingId), refusals: value.refusals.filter(refusal => refusal.listingId === sellTarget.listingId) } : value;
  if (sellSeed && sellSeed.amount === quoteAmount && sellSeed.refresh === quoteRefresh) {
   const value = forTarget(sellSeed.quote);
   setQuoteState({ key: quoteKey, refresh: quoteRefresh, value, selectedId: value.routes[0]?.routeId ?? '', loading: false, error: null, chooseAgain: false });
   return;
  }
  setQuoteState(state => ({ key: quoteKey, refresh: quoteRefresh, value: state?.key === quoteKey ? state.value : null, selectedId: state?.key === quoteKey ? state.selectedId : '', loading: true, error: null, chooseAgain: state?.key === quoteKey ? state.chooseAgain : false }));
  const current = () => active && requestRef.current.key === quoteKey && requestRef.current.refresh === quoteRefresh && requestRef.current.page === '/compare';
  const timer = setTimeout(() => { client.quote({ ticker, side, amount: quoteAmount, ...(quote ? { slippageBps: quote.slippageBps } : {}) }, controller.signal).then(value => { if (current()) setQuoteState(state => state ? completeCompareQuote(state, quoteKey, quoteRefresh, forTarget(value)) : state) }).catch(e => { if (current() && !controller.signal.aborted) setQuoteState(state => state && state.key === quoteKey && state.refresh === quoteRefresh ? { ...state, loading: false, error: quoteFailure(e, side) } : state) }) }, 350);
  return () => { active = false; clearTimeout(timer); controller.abort() };
 }, [page, ticker, side, quoteAmount, quoteRefresh, quoteKey, sellTarget, sellSeed, invalidAmount]);
 useEffect(() => { if (!ticker || page !== '/compare') return; let active = true; setDetails(null); Promise.allSettled([client.passports(ticker), client.history(ticker), client.depth(ticker), client.corporateActions(ticker)] as const).then(([p, h, d, c]) => { if (!active) return; setDetails({ ticker, passports: p.status === 'fulfilled' ? p.value : null, history: h.status === 'fulfilled' ? h.value : null, depth: d.status === 'fulfilled' ? d.value : null, actions: c.status === 'fulfilled' ? c.value : null }) }); return () => { active = false } }, [ticker, page]);
 useEffect(() => { if (!config || config.mode === 'data') return; const controller = new AbortController(); let active = true; client.eligibility(wallet?.address, controller.signal).then(value => { if (active) setEligibilityState({ wallet, refresh, value, error: '' }) }).catch(() => { if (active && !controller.signal.aborted) setEligibilityState({ wallet, refresh, value: null, error: 'Unable to check eligibility. Refresh and try again.' }) }); return () => { active = false; controller.abort() } }, [config, wallet, refresh]);
 useEffect(() => { if (!activeId) return; let active = true; setRecord(null); setReceipt(null); setVerification(null); setRecordError(''); setRecordLoading(true); client.buildStatus(activeId).then(async result => { if (!active) return; setRecord(result); if (result.receipt) { const exact = await client.receipt(result.receipt.id); if (exact.body.buildId !== activeId) throw new Error('Receipt belongs to a different trade.'); if (active) setReceipt(exact) } }).catch(e => { if (active) setRecordError(errorMessage(e)) }).finally(() => { if (active) setRecordLoading(false) }); return () => { active = false } }, [activeId, refresh]);
 useEffect(() => { if (!receipt) return; let active = true; setVerification(null); if (!config?.receiptSigner) { setVerification('No signer is available to verify this receipt.'); return } verifyReceipt(receipt, config.receiptSigner).then(ok => { if (active) setVerification(ok) }).catch(() => { if (active) setVerification('Could not verify the receipt. Check the transaction in your wallet.') }); return () => { active = false } }, [receipt, config?.receiptSigner]);
 const toggleWatch = (t: string) => { const next = watch.includes(t) ? watch.filter(x => x !== t) : [...watch, t]; setWatch(next); if (!saveLocal('kerb-watchlist', next)) setNotice('Storage is unavailable. Your watchlist will last for this visit only.') };
 const track = async (id: string, txHash?: string, kind: 'approval' | 'swap' = 'swap') => { setTracked(await updateTrackedBuildLocked(localStorage, navigator.locks, id, txHash ? (kind === 'approval' ? { approvalHash: txHash } : { txHash }) : {})) };
 const recover = async (item: TrackedBuild) => { if (!item.txHash || !/^0x[0-9a-fA-F]{64}$/.test(item.txHash)) { setRecoveryMessage('No valid transaction hash is saved for this trade.'); return } setRecoveryMessage(''); try { const result = await client.report(item.id, item.txHash as `0x${string}`); setRecoveryMessage(result.txHash.toLowerCase() === item.txHash.toLowerCase() ? 'Transaction reported. Check its status below.' : 'The reported hash did not match. Check your wallet before taking any action.') } catch { setRecoveryMessage('Could not report the transaction. Check its status below and do not send it again.') } finally { setActiveId(item.id); setRefresh(n => n + 1) } };
 const openId = async () => { const id = recordId.trim(); if (!id) return; try { await track(id); setActiveId(id); setRefresh(n => n + 1) } catch (e) { setRecordError(errorMessage(e)) } };
 const recoverEntered = async () => { const hash = hashInput.trim(); if (!activeId || !/^0x[0-9a-fA-F]{64}$/.test(hash)) { setRecordError('Enter the original 32-byte transaction hash.'); return } try { if (readTrackedBuilds(localStorage).find(r => r.id === activeId)?.pending) { setRecordError('Resolve the uncertain wallet request above before reporting a transaction.'); return } await track(activeId, hash); await recover({ id: activeId, txHash: hash }) } catch (e) { setRecordError(errorMessage(e)) } };
 const resolvePending = async (item: TrackedBuild, withHash: boolean) => { const hash = hashInput.trim(); if (withHash && !/^0x[0-9a-fA-F]{64}$/.test(hash)) { setRecordError('Enter the original 32-byte wallet transaction hash.'); return } if (!withHash && !window.confirm('Only clear this warning after checking your wallet and confirming that no transaction was sent. If the outcome is unknown, cancel and keep this warning. Clear it?')) return; try { setTracked(await resolveTrackedSend(localStorage, navigator.locks, item.id, withHash ? hash : undefined)); setRecordError(''); setHashInput(''); setRecoveryMessage(withHash ? `Original ${item.pending} hash saved. ${item.pending === 'approval' ? 'Check it in your wallet; it is not a swap.' : 'Report it from the saved build.'}` : 'Warning cleared after your confirmation that no transaction was sent.') } catch (e) { setRecordError(errorMessage(e)) } };
 const term = search.trim().toLowerCase();
 const filtered = assets?.filter(a => (!watchOnly || watch.includes(a.ticker)) && (!term || `${a.ticker} ${a.name}`.toLowerCase().includes(term))) ?? [];
 const amountError = quoteAmount && invalidAmount ? 'Enter a positive decimal amount.' : quoteError?.field ? quoteError.message : '';
 const exactOutput = selected ? (side === 'buy' ? rawUnits(selected.expectedOutRaw, selected.decimals) : decimal(selected.expectedNetUsd)) : '—';
 const approvals = page === '/receipts' ? tracked.filter(r => r.approvalHash) : [];
 const currentRecord = record?.build.buildId === activeId ? record : null;
 const currentReceipt = receipt?.body.buildId === activeId ? receipt : null;
 const activeTracked = tracked.find(r => r.id === activeId);
 const submission = currentRecord?.submissions.find(s => s.status === 'confirmed' || s.status === 'reverted') ?? currentRecord?.submissions.at(-1);
 const receiptStatus = verification === true ? currentReceipt?.body.status : undefined;
 const tradeStatus = receiptStatus === 'settled_with_discrepancy' || submission?.reconciliation?.ok === false ? 'Settlement needs review' :
  receiptStatus === 'reverted' || submission?.status === 'reverted' ? 'Trade failed on-chain' :
   receiptStatus === 'settled' ? 'Trade settled' :
    submission?.status === 'confirmed' ? 'Confirmed on-chain' :
     submission?.status === 'replaced' ? 'Transaction replaced' :
      submission?.status === 'dropped' ? 'Transaction dropped' :
       submission?.status === 'rejected' ? 'Transaction not accepted' :
        submission?.status === 'pending' ? 'Waiting for confirmation' :
         currentRecord ? buildLabels[currentRecord.build.status] : '';
 return <div className="console"><aside ref={sidebarRef} id="workspace-sidebar" role={mobile && menu ? 'dialog' : undefined} aria-modal={mobile && menu ? true : undefined} aria-label={mobile && menu ? 'Workspace navigation' : undefined} inert={mobile && !menu} className={`sidebar ${menu ? 'sidebar-open' : ''}`}><Brand /><button className="sidebar-close circle" onClick={() => setMenu(false)} aria-label="Close sidebar"><X size={18} /></button><div className="workspace-label"><span className="tiny-dot" />PERSONAL WORKSPACE</div><nav aria-label="Console navigation">{nav.map(([path, label, Icon]) => <a key={path} className={page === path ? 'active' : ''} href={'/dashboard' + path} onClick={() => setMenu(false)}><Icon size={17} />{label}{label === 'Watchlist' && <span className="nav-count">{watch.length}</span>}</a>)}</nav><div className="sidebar-bottom"><a className="sidebar-docs" href="/docs"><img src="/media/mascot.png" width={20} height={20} alt="" />Documentation <ArrowUpRight size={12} /></a><a href="/"><ArrowLeft size={16} />Back to website</a><span className="sidebar-foot">KERB AGENTS / CONSOLE</span></div></aside>
  <div className="console-main" inert={mobile && menu}><header className="console-header"><div><button ref={sidebarTriggerRef} className="sidebar-toggle circle" onClick={() => setMenu(!menu)} aria-label="Open sidebar" aria-expanded={menu} aria-controls="workspace-sidebar"><Menu size={18} /></button><span>Workspace</span><span className="breadcrumb-divider">/</span><strong>{page === '/watchlist' ? 'Watchlist' : page === '/receipts' ? 'Receipts' : page === '/compare' ? 'Compare' : 'Overview'}</strong></div><div className="header-actions">{config?.mode === 'trade' && <WalletControl lifecycle={lifecycle} view={walletView} open={walletOpen} onOpenChange={setWalletOpen} />}</div></header>
   <main id="main" className="dashboard-content"><div className="dashboard-intro world-banner compact-banner"><img className="dashboard-border-art" src="/media/border-corner-v2.png" alt="" /><div><h1>{page === '/receipts' ? <>Trade <em>receipts</em></> : page === '/watchlist' ? <>Your <em>watchlist</em></> : page === '/compare' ? <>Compare <em>issuers</em></> : <>Browse <em>stocks</em></>}</h1><p>{page === '/receipts' ? 'Check the outcome of your trades.' : page === '/watchlist' ? 'Revisit your saved stocks.' : page === '/compare' ? 'See what the same amount gets you from each issuer.' : 'Find a stock and compare its tokens.'}</p></div><div className="dashboard-mascot"><Scene name="mission" /></div></div>
    {(configError || catalogError || config?.mode === 'data' || !config) && <div className="sample-notice" role="status"><Info size={13} aria-hidden="true" /><span>{configError || (config?.mode === 'data' ? 'Market information only. Trading is unavailable.' : catalogError || 'Connecting…')}</span>{(configError || catalogError) && <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button>}</div>}
    <div className="dashboard-notices">
     {notice && <p className="notice" role="alert">{notice}</p>}
     {page === '/compare' && boardError && <p className="notice" role="status">{boardError} <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></p>}
     {page === '/compare' && tracked.some(r => r.pending) && <p className="notice" role="alert">A wallet request is unresolved. <a href="/dashboard/receipts">Check it in Receipts</a> before sending again.</p>}
     {page === '/receipts' && recoveryMessage && <p className="notice" role="status">{recoveryMessage}</p>}
     {page === '/receipts' && tracked.filter(r => r.pending).map(r => <section className="panel layer-frame rules-list" key={`pending-${r.id}`}><h3>{r.pending === 'approval' ? 'Token approval' : 'Trade'} status unknown</h3><p>Check your wallet before sending again. If the transaction was sent, save its original hash below.</p><label className="field-label" htmlFor={`pending-${r.id}`}>Original transaction hash</label><div className="recovery-action-row"><input id={`pending-${r.id}`} value={hashInput} onChange={e => setHashInput(e.target.value)} placeholder="0x…" /><Button size="sm" onClick={() => void resolvePending(r, true)}>Save original hash</Button></div><Button variant="outline" size="sm" onClick={() => void resolvePending(r, false)}>I checked: nothing was sent</Button><p>Reference: {r.id}</p></section>)}
    </div>
    {page === '/receipts' ? <section className="panel layer-frame receipts-panel">
     <div className="panel-heading"><h2>Recent activity</h2></div>
     {tracked.length > 0 ? <div className="receipt-list">{tracked.map(r => <div key={r.id}><button aria-pressed={activeId === r.id} onClick={() => setActiveId(r.id)}><Receipt size={20} aria-hidden="true" /><div><strong>{r.pending ? 'Wallet status unknown' : r.txHash ? 'Trade submitted' : r.approvalHash ? 'Token approval saved' : 'Trade prepared'}</strong><small title={r.id}>Reference ending in {r.id.slice(-8)}</small></div><ArrowUpRight size={16} aria-hidden="true" /></button></div>)}</div> :
      <div className="empty-state"><Receipt size={30} aria-hidden="true" /><h3>No trades on this device yet</h3><Button asChild variant="outline"><a href="/dashboard/compare">Compare stocks</a></Button></div>}
     {recordError && <p className="field-error" role="alert">{recordError}</p>}
     {activeId && <section className="receipt-summary" aria-label="Trade status">
      {recordLoading ? <p role="status">Checking trade status…</p> : currentRecord && <>
       <h3 role="status">{tradeStatus}</h3>
       {currentReceipt ? <>
        <div className="receipt-actions"><Button ref={receiptTriggerRef} onClick={() => setReceiptOpen(true)}>View receipt</Button><Button variant="outline" onClick={() => exportRecord(currentReceipt, currentReceipt.id)}>Download receipt <Download size={14} /></Button></div>
        <Dialog open={receiptOpen} onOpenChange={open => { setReceiptOpen(open); if (!open) requestAnimationFrame(() => receiptTriggerRef.current?.focus()) }} title="Trade receipt" description="Amounts, fees and the outcome of your trade."><ReceiptDetails receipt={currentReceipt} config={config} assets={assets} verification={verification} /><Button onClick={() => exportRecord(currentReceipt, currentReceipt.id)}>Download receipt <Download size={14} /></Button></Dialog>
       </> : <p>No signed receipt is available yet.</p>}
       <Button variant="ghost" size="sm" onClick={() => setRefresh(n => n + 1)}>Refresh status</Button>
      </>}
      <details className="dashboard-disclosure">
       <summary>Transaction details{config?.mode === 'trade' ? ' and recovery' : ''}</summary>
       <p>Trade reference: {activeId}</p>
       {currentRecord?.submissions.map(s => <p key={s.id}>{s.txHash} · {s.status}{s.detail && ` · ${s.detail}`}{s.reconciliation && !s.reconciliation.ok && ` · ${s.reconciliation.issues.join('; ')}`}</p>)}
       {config?.mode === 'trade' && <>
        {activeTracked?.txHash && <Button variant="outline" size="sm" onClick={() => recover(activeTracked)}>Report saved hash</Button>}
        <p>If a send was interrupted, use the original transaction hash from your wallet. Do not send again.</p>
        <label className="field-label" htmlFor="recovery-hash">Original transaction hash</label><div className="recovery-action-row"><input id="recovery-hash" value={hashInput} onChange={e => setHashInput(e.target.value)} placeholder="0x…" /><Button size="sm" onClick={recoverEntered}>Save and report</Button></div>
       </>}
      </details>
     </section>}
     <details className="dashboard-disclosure">
      <summary>Find a missing trade</summary>
      <label className="field-label" htmlFor="record-id">Trade reference (build ID)</label><div className="recovery-action-row"><input id="record-id" value={recordId} onChange={e => setRecordId(e.target.value)} placeholder="Enter the trade reference" /><Button size="sm" onClick={openId}>Find trade</Button></div>
     </details>
     {approvals.length > 0 && <details className="dashboard-disclosure"><summary>Saved token approvals</summary><p>These approvals are not trades. Check them in your wallet.</p><ul>{approvals.map(r => <li key={r.id}>{r.approvalHash} · {r.id}</li>)}</ul></details>}
    </section> : catalogError ? <div className="empty-state layer-frame" role="alert"><h2>Market catalog unavailable.</h2><p>{catalogError}</p></div> : !assets ? <div className="empty-state layer-frame" role="status">Loading stocks…</div> : page === '' ? <Overview assets={assets} board={board} boardError={boardError} boardLoading={boardLoading} watch={watch} tracked={tracked} toggleWatch={toggleWatch} /> : page === '/watchlist' ? <Watchlist assets={assets} board={board} boardError={boardError} boardLoading={boardLoading} watch={watch} toggleWatch={toggleWatch} /> : invalidQuery ? <div className="empty-state layer-frame"><Search size={30} /><h2>Ticker not available.</h2><p>We couldn’t find {query}.</p><Button asChild><a href="/dashboard/compare">Browse supported tickers <ArrowRight size={15} /></a></Button></div> : asset ? <>
     <div className="catalog-toolbar">
      <div className="search-field"><Search size={16} /><input aria-label="Search tickers" placeholder="Search stocks or tickers" value={search} onChange={e => setSearch(e.target.value)} />{search && <button onClick={() => setSearch('')} aria-label="Clear search"><X size={14} /></button>}</div>
      <button className="watch-filter" aria-pressed={watchOnly} onClick={() => setWatchOnly(!watchOnly)}>
       <Star size={15} aria-hidden="true" fill={watchOnly ? 'currentColor' : 'none'} /> Watchlist
      </button>
      <span className="catalog-count">{filtered.length} {filtered.length === 1 ? 'stock' : 'stocks'}</span>
     </div>
     {filtered.length ? <div className="asset-strip ticker-scroll" role="region" aria-label="Stocks to compare" tabIndex={0}>{filtered.map(a => {
      const row = boardRow(board, a.ticker);
      const saved = watch.includes(a.ticker);
      return <div className={`asset-tile layer-frame ${ticker === a.ticker ? 'selected' : ''}`} key={a.ticker}>
       <button className="asset-select" aria-pressed={ticker === a.ticker} onClick={() => navigate('/dashboard/compare?ticker=' + encodeURIComponent(a.ticker))}>
        <AssetLogo ticker={a.ticker} /><div><strong>{a.ticker}</strong><span>{a.name}</span></div>
        <span className="asset-price">{row?.reference ? '$' + decimal(row.reference.mid) : '—'}<small>{row?.reference ? <time dateTime={row.reference.generatedAt} title={referencePriceLabel(row.reference.source)}>{relativeAge(row.reference.generatedAt, now)}</time> : boardLoading ? <span className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</span> : 'Price unavailable'}</small></span>
       </button>
       <button className="star-button" onClick={() => toggleWatch(a.ticker)} aria-label={`${saved ? 'Remove' : 'Add'} ${a.ticker} ${saved ? 'from' : 'to'} watchlist`} aria-pressed={saved}><Star size={14} fill={saved ? 'currentColor' : 'none'} /></button>
      </div>;
     })}</div> : <div className="empty-state layer-frame" role="status">
      {watchOnly && !watch.length ? 'Your watchlist is empty. Turn off the filter and star a stock to add it.' : watchOnly ? 'No matching stocks in your watchlist.' : 'No matching tickers.'}
     </div>}
     <div className="dashboard-grid"><div className="market-column"><ComparisonAnalysis asset={asset} quote={quote} reference={reference} selectedId={selectedId} onSelect={selectRoute} loading={quoting} error={quoteError?.message || ''} priceLoading={boardLoading} />
      <details open className="panel layer-frame issuer-panel dashboard-disclosure">
       <summary>Market details</summary>
       <div className="data-tabs" role="tablist" aria-label="Ticker detail views">{['Issuers', 'Reference marks', 'Rules'].map(t => <button key={t} role="tab" aria-selected={tab === t} aria-controls="ticker-panel" id={'view-' + t.replaceAll(' ', '-')} tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={e => { const views = ['Issuers', 'Reference marks', 'Rules']; let index = views.indexOf(t); if (e.key === 'ArrowRight') index = (index + 1) % views.length; else if (e.key === 'ArrowLeft') index = (index + views.length - 1) % views.length; else if (e.key === 'Home') index = 0; else if (e.key === 'End') index = views.length - 1; else return; e.preventDefault(); setTab(views[index]); document.getElementById('view-' + views[index].replaceAll(' ', '-'))?.focus() }}>{t}</button>)}</div>
       <div role="tabpanel" id="ticker-panel" aria-labelledby={'view-' + tab.replaceAll(' ', '-')}>{tab === 'Issuers' ? <>
        <div className="issuer-labels"><span>Issuer / token</span><span>Network</span><span>Routes</span><span /></div>
        {asset.listings.map(l => { const routes = quote?.routes.filter(r => r.listingId === l.listingId) || []; return <div className="issuer-row" key={l.listingId}><span className="issuer-identity"><IssuerLogo issuer={issuerName(l.issuer)} /><span><strong>{issuerName(l.issuer)}</strong><small>{l.symbol}</small></span></span><span className="chain-tag">Robinhood Chain</span><span className="shares-value">{quoting ? 'Checking…' : quote ? routes.length : '—'}{!l.verified && <small>Token conversion not verified</small>}</span></div> })}
       </> : tab === 'Reference marks' ? <div className="marks-list">
        {reference ? <div><div><strong>{referencePriceLabel(reference.source)}</strong><span>USD per underlying share · {age(reference.generatedAt)}</span></div><strong>${decimal(reference.mid)}</strong></div> : boardLoading ? <p className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</p> : <p>Reference price unavailable.</p>}
        {quote?.chainlink.map(m => { const symbol = asset.listings.find(l => l.listingId === m.listingId)?.symbol; return <div key={m.listingId}><div><strong>{symbol ? `Chainlink · ${symbol}` : 'Chainlink'}</strong><span>USD per token · {age(m.updatedAt)}</span></div><strong>${decimal(m.price)}</strong></div> })}
       </div> : <div className="rules-list">{!currentDetails ? <p>Loading issuer details…</p> : <><PassportFacts passports={currentDetails.passports} /><div><strong>Eligibility</strong><span>{config?.mode === 'data' ? 'Trading is unavailable.' : eligibilityMessage(eligibility, eligibilityError, !!config?.routingEnabled, !!wallet)}</span></div></>}</div>}
        {currentDetails && <MarketContext history={currentDetails.history} depth={currentDetails.depth} actions={currentDetails.actions} />}
       </div></details></div>
      <aside className="route-panel panel layer-frame"><div className="panel-heading"><h2>Trade preview</h2></div><label className="field-label" htmlFor="trade-side">Buy or sell</label><div className="select-wrap"><select id="trade-side" value={side} onChange={e => { const next = e.target.value as 'buy' | 'sell'; setMaxSell(null); setAmount(next === 'sell' ? '' : '1'); setSide(next) }}><option value="buy">Buy</option><option value="sell">Sell</option></select><ChevronDown size={14} /></div><label className="amount-box"><span>{side === 'buy' ? 'You pay' : 'You sell'} <small>{side === 'buy' ? 'USDG' : 'Underlying shares'}</small></span><input aria-label={side === 'buy' ? 'USDG to spend' : 'Underlying shares to sell'} aria-invalid={!!amountError} aria-describedby={amountError ? 'amount-error' : undefined} inputMode="decimal" className={side === 'sell' && quoteAmount.length > 14 ? 'amount-precise' : undefined} title={side === 'sell' && quoteAmount ? quoteAmount : undefined} value={quoteAmount} onChange={e => { setMaxSell(current => current ? { ...current, seed: null } : null); setAmount(e.target.value) }} /><span className="amount-hint">{side === 'buy' ? 'Includes the Kerb fee' : 'Enter the share value your tokens represent.'}</span></label>
       {side === 'sell' && config?.mode === 'trade' && <SellBalances key={ticker} asset={asset} wallet={wallet} config={config} passports={currentDetails?.passports ?? null} prices={boardRow(board, ticker)?.listings} referencePrice={reference?.mid ?? null} refresh={balanceRefresh} quote={client.quote} onMax={(listingId, result) => {
        const current = requestRef.current;
        if (!wallet || current.wallet !== wallet || current.key !== quoteKey || current.refresh !== quoteRefresh || current.page !== '/compare') return;
        setMaxSell({ wallet, ticker, listingId, seed: { ...result, refresh: quoteRefresh } });
        setAmount(result.amount);
       }} />}
       {sellTarget && <div className="sell-target"><p className="amount-hint" role="status">Selling {sellTarget.symbol} · {issuerName(sellTarget.issuer)}.{sellSeed?.limited && <> Limited to ${config?.maxTradeUsd} per trade.</>}</p><Button type="button" variant="ghost" size="sm" onClick={() => { setMaxSell(null); setAmount('') }}>Compare all issuers</Button></div>}
       {amountError && <p id="amount-error" className="field-error" role="alert">{amountError}</p>}
       <div className="receive-box">
        <span>You receive {selected && <small>{issuerName(selected.issuer)}</small>}</span>
        <strong className="estimated-output" title={exactOutput}>{compactDecimal(exactOutput, 8)} {selected && <small>{side === 'buy' ? selected.symbol : 'USDG'}</small>}</strong>
        {selected && side === 'buy' && <p>Equivalent to {shareEquivalent(selected.expectedShares, ticker)}</p>}
       </div>
       {quote && (quoting || quoteError || expired) && <p className="quote-status" role="status">{quoting ? 'Refreshing quote…' : quoteError ? 'Refresh failed. The previous quote cannot be used.' : 'Quote expired. Refresh it to continue.'}</p>}
       {quote && quoteState?.chooseAgain && <p role="status">That route is no longer available. Choose another route.</p>}
       {selected?.flags.map(flag => <p className="route-disclaimer" role="status" key={flag}>{quoteFlagMessage(flag)}</p>)}
       {quoteError && !quoteError.field && <p className="field-error" role="alert">{quoteError.message}</p>}
       {(expired || quoteError?.retry || (quote && quoteError) || eligibilityError) && <Button variant="outline" disabled={buildOpen} onClick={() => { setQuoteRefresh(n => n + 1); setRefresh(n => n + 1) }}>{eligibilityError ? 'Refresh quote and eligibility' : 'Refresh quote'}</Button>}
       {config?.mode === 'trade' && <>{(!eligibility?.canTrade || !wallet || !config.routingEnabled || eligibilityError) && <div className="eligibility-result refused" role="status"><Info size={14} aria-hidden="true" /><p>{eligibilityMessage(eligibility, eligibilityError, config.routingEnabled, !!wallet)}</p></div>}<Button className="build-button" disabled={!selected || !quote || quoting || !!quoteError || expired || !config.routingEnabled || !eligibility?.canTrade} onClick={() => { if (!quote || !Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= Date.now()) { setNow(Date.now()); return } setBuildOpen(true) }}>Review route <ArrowUpRight size={15} /></Button></>}
       {quote && <><p className="route-disclaimer">A token is not a share. Quotes are estimates.</p><details className="dashboard-disclosure market-disclosure"><summary>Quote details and risks</summary>
        {selected && <dl className="quote-details"><div><dt>Exact estimated output</dt><dd>{exactOutput} {side === 'buy' ? selected.symbol : 'USDG'}</dd></div><div><dt>Minimum received</dt><dd>{side === 'buy' ? `${rawUnits(selected.minOutRaw, selected.decimals)} ${selected.symbol}` : `${decimal(selected.minNetUsd)} USDG`}</dd></div><div><dt>Kerb fee</dt><dd>{decimal(selected.kerbFee.usd)} USDG</dd></div><div><dt>Estimated network fee</dt><dd>{decimal(selected.gas.eth)} ETH{selected.gas.usd !== null && ` · ${decimal(selected.gas.usd)} USD`}</dd></div><div><dt>Route</dt><dd>{selected.routeLabel}</dd></div><div><dt>Price tolerance</dt><dd>{quote.slippageBps / 100}%</dd></div><div><dt>Shares per token</dt><dd>{decimal(selected.sharesPerToken)}</dd></div><div><dt>Quote expires</dt><dd><time dateTime={quote.expiresAt}>{new Date(quote.expiresAt).toLocaleTimeString()}</time></dd></div></dl>}
        {quote.disclosures.map(d => <p key={d}>{d}</p>)}
       </details></>}</aside></div></> : <div className="empty-state layer-frame">No stocks are available.</div>}
    <div className="console-bottom"><span><span className="tiny-dot" />YOUR KEYS STAY YOURS</span><a href="/docs#rules">Read the rules <ArrowUpRight size={12} /></a></div></main></div>
  {config && quote && selected && <TradeDialog key={`${quote.quoteId}:${selected.routeId}`} open={buildOpen} onOpenChange={open => { setBuildOpen(open); if (!open && side === 'sell') setBalanceRefresh(n => n + 1) }} config={config} assets={assets} quote={quote} route={selected} wallet={wallet} onWallet={onWallet} onConnect={() => { setBuildOpen(false); setWalletOpen(true) }} onTracked={track} />}
 </div>;
}
