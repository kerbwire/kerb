import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, Search, ArrowUpRight, ArrowRight, ArrowLeft, Star, LayoutDashboard, Layers, Receipt, ChevronDown, Info, Download, Menu, X, LoaderCircle } from 'lucide-react';
import { createKerbClient, verifyReceipt, type ApiConfig, type Asset, type Board, type Quote, type Eligibility, type BuildStatusResponse, type SignedReceipt, type PassportsResponse, type PremiumHistory, type Depth, type CorporateActionsResult } from '../../src/client';
import { navigate } from './App';
import { Overview, Watchlist } from './dashboard/Overview';
import { Access, CompareControls, OtherDetails, allAssets, useOtherMarkets } from './dashboard/Markets';
import { parseReview, type Review } from '../../src/markets/review';
import { extraAssets, resolveMarket } from '../../src/markets/model';
import { ComparisonAnalysis } from './dashboard/ComparisonAnalysis';
import { TradeDialog } from './dashboard/TradeDialog';
import { ReceiptDetails } from './dashboard/ReceiptDetails';
import { RecentActivity, requestedTrade, tradeStatus } from './dashboard/RecentActivity';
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
type Details = { ticker: string, passports: PassportsResponse | null, depth: Depth | null, actions: CorporateActionsResult | null };
type MaxSell = { wallet: WalletSession; ticker: string; listingId: string; seed: { amount: string; quote: Quote; limited: boolean; refresh: number } | null };
export type CompareQuoteState = { key: string, refresh: number, value: Quote | null, selectedId: string, loading: boolean, error: QuoteFailure | null, chooseAgain: boolean };
export function quoteForContext(state: CompareQuoteState | null, key: string): Quote | null {
 return state?.key === key ? state.value : null;
}
export function completeCompareQuote(state: CompareQuoteState, key: string, refresh: number, value: Quote, draft?: Review | null): CompareQuoteState {
 if (state.key !== key || state.refresh !== refresh) return state;
 if (draft && !state.value) {
  const requested = value.routes.find(r => r.issuer === draft.issuer && r.token.toLowerCase() === draft.token.toLowerCase());
  return { ...state, value, selectedId: requested?.routeId ?? '', loading: false, error: null, chooseAgain: !requested };
 }
 const selected = state.value?.routes.find(route => route.routeId === state.selectedId);
 const match = selected ? matchingRoute(value.routes, selected) : null;
 return { ...state, value, selectedId: state.value ? (match?.routeId || '') : (value.routes[0]?.routeId || ''), loading: false, error: null, chooseAgain: selected ? !match : state.chooseAgain };
}
export function Dashboard({ url, wallet, onWallet, lifecycle, walletView }: { url: string, wallet: WalletSession | null, onWallet: (wallet: WalletSession | null, expected: WalletSession | null) => void, lifecycle: WalletLifecycle, walletView: WalletView }) {
 const review = parseReview(url);
 const draft = review === 'invalid' ? null : review;
 const query = new URLSearchParams(url.split('?')[1] || '').get('ticker');
 const page = url.split('?')[0].replace('/dashboard', '') || '';
 const [assets, setAssets] = useState<Asset[] | null>(null), [board, setBoard] = useState<Board | null>(null), [config, setConfig] = useState<ApiConfig | null>(null);
 const [catalogError, setCatalogError] = useState(''), [boardError, setBoardError] = useState(''), [configError, setConfigError] = useState('');
 const [boardLoading, setBoardLoading] = useState(true);
 const [amount, setAmount] = useState(draft?.amount ?? '1000'), [side, setSide] = useState<'buy' | 'sell'>(draft?.side ?? 'buy');
 const [maxSell, setMaxSell] = useState<MaxSell | null>(null), [balanceRefresh, setBalanceRefresh] = useState(0);
 const [quoteState, setQuoteState] = useState<CompareQuoteState | null>(null), [quoteRefresh, setQuoteRefresh] = useState(0), [refresh, setRefresh] = useState(0);
 const [details, setDetails] = useState<Details | null>(null), [tab, setTab] = useState('Issuers'), [now, setNow] = useState(Date.now());
 const [history, setHistory] = useState<PremiumHistory | null>(null);
 const [eligibilityState, setEligibilityState] = useState<{ wallet: WalletSession | null, refresh: number, value: Eligibility | null, error: string } | null>(null);
 const eligibility = eligibilityState && eligibilityState.wallet === wallet && eligibilityState.refresh === refresh ? eligibilityState.value : null, eligibilityError = eligibilityState && eligibilityState.wallet === wallet && eligibilityState.refresh === refresh ? eligibilityState.error : '';
 const [walletOpen, setWalletOpen] = useState(false), [buildOpen, setBuildOpen] = useState(false);
 const [menu, setMenu] = useState(false), [mobile, setMobile] = useState(() => matchMedia('(max-width:700px)').matches), [notice, setNotice] = useState('');
 const sidebarRef = useRef<HTMLElement>(null), sidebarTriggerRef = useRef<HTMLButtonElement>(null);
 const [watch, setWatch] = useState<string[]>(() => readLocal('kerb-watchlist', [], (v): v is string[] => Array.isArray(v) && v.every(t => typeof t === 'string')));
 const [choice,setChoice] = useState<{key:string;address:string}|null>(null);
 const [more,setMore] = useState(false);
 const [tracked, setTracked] = useState<TrackedBuild[]>(() => { try { return readTrackedBuilds(localStorage) } catch { return [] } });
 const [recordId, setRecordId] = useState(''), [hashInput, setHashInput] = useState(''), [activeId, setActiveId] = useState(''), [record, setRecord] = useState<BuildStatusResponse | null>(null), [receipt, setReceipt] = useState<SignedReceipt | null>(null), [recordError, setRecordError] = useState(''), [recoveryMessage, setRecoveryMessage] = useState(''), [verification, setVerification] = useState<boolean | string | null>(null), [recordLoading, setRecordLoading] = useState(false);
 const receiptTriggerRef = useRef<HTMLButtonElement | null>(null);
 const openTrade = (id: string, trigger: HTMLButtonElement) => {
  receiptTriggerRef.current = trigger;
  setRecordLoading(true);
  setReceipt(null);
  setVerification(null);
  setRecordError('');
  setHashInput('');
  setRecoveryMessage('');
  setActiveId(id);
 };
 const universe = allAssets(assets || []);
 const canonical = query ? resolveMarket(query,(assets||[]).map(a=>a.ticker)) : assets?.[0]?.ticker;
 const candidate = assets ? findAsset(universe,canonical??null) : undefined;
 const invalidReview = review === 'invalid' || (draft && assets && (candidate?.ticker !== draft.ticker || !candidate.listings.some(l=>l.issuer===draft.issuer && l.address.toLowerCase()===draft.token.toLowerCase())));
 const asset = invalidReview ? undefined : candidate, ticker = asset?.ticker || '';
 const extra = extraAssets.find(a=>a.ticker===ticker);
 const unit = extra?.unit ?? 'share';
 const invalidQuery = !!assets && !!query && !asset;
 const sellTarget = side === 'sell' && maxSell && maxSell.wallet === wallet && maxSell.ticker === ticker ? asset?.listings.find(listing => listing.listingId === maxSell.listingId) : undefined;
 const sellSeed = sellTarget ? maxSell?.seed : null;
 const quoteAmount = maxSell && !sellTarget ? '' : amount;
 const quoteKey = `${ticker}|${side}|${quoteAmount}${sellTarget ? `|${sellTarget.listingId}` : ''}`;
 const quote = quoteForContext(quoteState, quoteKey);
 const badSize = Number(quoteAmount)>(config?.maxTradeUsd??5000) || (quoteAmount.split('.')[1]?.length??0)>(side==='buy'?6:18);
 const invalidAmount = badSize || quoteAmount.length>32 || !/^\d+(\.\d+)?$/.test(quoteAmount) || !/[1-9]/.test(quoteAmount);
 const quoting = !extra && page === '/compare' && !!ticker && !invalidAmount && (!quoteState || quoteState.key !== quoteKey || quoteState.refresh !== quoteRefresh || quoteState.loading);
 const quoteError = quoteState?.key === quoteKey && quoteState.refresh === quoteRefresh ? quoteState.error : null;
 const selectedId = quoteState?.key === quoteKey ? quoteState.selectedId : '';
 const requestRef = useRef({ key: quoteKey, refresh: quoteRefresh, page, wallet }); requestRef.current = { key: quoteKey, refresh: quoteRefresh, page, wallet };
 const selectRoute = (id: string) => setQuoteState(state => state && state.key === quoteKey ? { ...state, selectedId: id, chooseAgain: false } : state);
 const reference = quote?.reference ?? boardRow(board, ticker)?.reference ?? null;
 const external = useOtherMarkets(ticker,side,quoteAmount,quoteRefresh,page==='/compare' && !!ticker && !invalidAmount && !sellTarget);
 const picked = choice?.key===ticker && !sellTarget ? choice.address : '';
 const outside = external.data?.offers.find(o=>o.address===picked) ?? (extra && !picked ? external.data?.offers.find(o=>o.result) : undefined);
 const comparing = !!extra || !!picked;
 const selected = comparing || invalidAmount ? null : quote?.routes.find(r => r.routeId === selectedId) || null;
 const expired = !!quote && (!Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= now);
 const currentDetails = details?.ticker === ticker ? details : null;
 useEffect(() => { let active = true; client.assets().then(v => { if (active) setAssets(v.tickers) }).catch(() => { if (active) setCatalogError('Reload the market to try again.') }); client.board().then(v => { if (active) setBoard(v) }).catch(() => { if (active) setBoardError('Reference prices are temporarily unavailable.') }).finally(() => { if (active) setBoardLoading(false) }); client.config().then(v => { if (active) { setConfig(v); if(!draft && v.mode==='trade') setAmount(current=>current==='1000'?'1':current) } }).catch(() => { if (active) setConfigError('Unable to connect. Reload the market to try again.') }); return () => { active = false } }, []);
 useEffect(() => { const sync = () => { try { setTracked(readTrackedBuilds(localStorage)) } catch (e) { setNotice(`Tracked builds unavailable: ${errorMessage(e)}. Do not send until recovery storage is available.`) } }; sync(); const changed = (event: StorageEvent) => { if (event.key === null || event.key === 'kerb-builds-v1') sync(); if (event.key === null || event.key === 'kerb-watchlist') setWatch(readLocal('kerb-watchlist', [], (v): v is string[] => Array.isArray(v) && v.every(t => typeof t === 'string'))) }; window.addEventListener('storage', changed); return () => window.removeEventListener('storage', changed) }, []);
 useEffect(() => { const media = matchMedia('(max-width:700px)'); const change = () => { setMobile(media.matches); if (!media.matches) setMenu(false) }; media.addEventListener('change', change); return () => media.removeEventListener('change', change) }, []);
 useEffect(() => { if (!mobile || !menu) return; const sidebar = sidebarRef.current; if (!sidebar) return; const focusable = () => Array.from(sidebar.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex="0"]')).filter(element => element.getClientRects().length > 0); focusable()[0]?.focus(); const keydown = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setMenu(false); return } if (e.key !== 'Tab') return; const items = focusable(), first = items[0], last = items[items.length - 1]; if (!first) return; if (e.shiftKey && (document.activeElement === first || !sidebar.contains(document.activeElement))) { e.preventDefault(); last.focus() } else if (!e.shiftKey && (document.activeElement === last || !sidebar.contains(document.activeElement))) { e.preventDefault(); first.focus() } }; const focusin = (e: FocusEvent) => { if (e.target instanceof Node && !sidebar.contains(e.target)) focusable()[0]?.focus() }; document.addEventListener('keydown', keydown); document.addEventListener('focusin', focusin); return () => { document.removeEventListener('keydown', keydown); document.removeEventListener('focusin', focusin); const trigger = sidebarTriggerRef.current; if (trigger?.isConnected && trigger.getClientRects().length) trigger.focus() } }, [mobile, menu]);
 useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer) }, []);
 useEffect(() => { if (query && !page && asset) navigate('/dashboard/compare?ticker=' + encodeURIComponent(asset.ticker)) }, [query, page, asset]);
 useEffect(() => { setBuildOpen(false) }, [page, ticker, side, amount]);
 useEffect(() => { if (maxSell && !sellTarget) { setMaxSell(null); setAmount('') } }, [maxSell, sellTarget]);
 useEffect(() => {
  if (page !== '/compare' || !ticker || extra) return;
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
  const timer = setTimeout(() => { client.quote({ ticker, side, amount: quoteAmount, ...(quote ? { slippageBps: quote.slippageBps } : {}) }, controller.signal).then(value => { if (current()) setQuoteState(state => state ? completeCompareQuote(state, quoteKey, quoteRefresh, forTarget(value), !sellTarget && draft?.side === side ? draft : null) : state) }).catch(e => { if (current() && !controller.signal.aborted) setQuoteState(state => state && state.key === quoteKey && state.refresh === quoteRefresh ? { ...state, loading: false, error: quoteFailure(e, side) } : state) }) }, 350);
  return () => { active = false; clearTimeout(timer); controller.abort() };
 }, [page, ticker, side, quoteAmount, quoteRefresh, quoteKey, sellTarget, sellSeed, invalidAmount]);
 useEffect(() => {
  if (!ticker || page !== '/compare' || extra || !more) return;
  let active = true;
  setDetails(null);
  Promise.allSettled([client.passports(ticker), client.depth(ticker), client.corporateActions(ticker)] as const).then(([p, d, c]) => {
   if (active) setDetails({ ticker, passports: p.status === 'fulfilled' ? p.value : null, depth: d.status === 'fulfilled' ? d.value : null, actions: c.status === 'fulfilled' ? c.value : null });
  });
  return () => { active = false };
 }, [ticker, page, more]);
 const minute = Math.floor(now / 60_000);
 useEffect(() => {
  if (!ticker || page !== '/compare' || extra || !more) return;
  let active = true;
  const from = new Date((minute - 60) * 60_000).toISOString();
  client.history(ticker, { interval: '1m', from }).then(
   result => { if (active) setHistory(result) },
   () => { if (active) setHistory(null) },
  );
  return () => { active = false };
 }, [ticker, page, minute, more]);
 useEffect(() => { if (!config || page !== '/compare') return; const controller = new AbortController(); let active = true; client.eligibility(wallet?.address, controller.signal).then(value => { if (active) setEligibilityState({ wallet, refresh, value, error: '' }) }).catch(() => { if (active && !controller.signal.aborted) setEligibilityState({ wallet, refresh, value: null, error: 'Unable to check eligibility. Refresh and try again.' }) }); return () => { active = false; controller.abort() } }, [config, wallet, refresh, page]);
 useEffect(() => { if (!activeId) return; let active = true; setRecord(null); setReceipt(null); setVerification(null); setRecordError(''); setRecordLoading(true); client.buildStatus(activeId).then(async result => { if (!active) return; setRecord(result); if (result.receipt) { const exact = await client.receipt(result.receipt.id); if (exact.body.buildId !== activeId) throw new Error('Receipt belongs to a different trade.'); if (active) setReceipt(exact) } }).catch(e => { if (active) setRecordError(errorMessage(e)) }).finally(() => { if (active) setRecordLoading(false) }); return () => { active = false } }, [activeId, refresh]);
 useEffect(() => { if (!receipt) return; let active = true; setVerification(null); if (!config?.receiptSigner) { setVerification('No signer is available to verify this receipt.'); return } verifyReceipt(receipt, config.receiptSigner).then(ok => { if (active) setVerification(ok) }).catch(() => { if (active) setVerification('Could not verify the receipt. Check the transaction in your wallet.') }); return () => { active = false } }, [receipt, config?.receiptSigner]);
 const toggleWatch = (t: string) => { const next = watch.includes(t) ? watch.filter(x => x !== t) : [...watch, t]; setWatch(next); if (!saveLocal('kerb-watchlist', next)) setNotice('Storage is unavailable. Your watchlist will last for this visit only.') };
 const track = async (id: string, txHash?: string, kind: 'approval' | 'swap' = 'swap') => { setTracked(await updateTrackedBuildLocked(localStorage, navigator.locks, id, txHash ? (kind === 'approval' ? { approvalHash: txHash } : { txHash }) : {})) };
 const recover = async (item: TrackedBuild) => {
  if (!item.txHash || !/^0x[0-9a-fA-F]{64}$/.test(item.txHash)) { setRecoveryMessage('No valid transaction hash is saved for this trade.'); return }
  setRecoveryMessage('');
  try {
   const result = await client.report(item.id, item.txHash as `0x${string}`);
   setRecoveryMessage(result.txHash.toLowerCase() === item.txHash.toLowerCase() ? 'Transaction reported. Check its status.' : 'The reported hash did not match. Check your wallet before taking any action.');
  } catch { setRecoveryMessage('Could not report the transaction. Check your wallet and do not send it again.') }
  finally { setRefresh(n => n + 1) }
 };
 const openId = async (trigger: HTMLButtonElement) => {
  const id = recordId.trim();
  if (!id) return;
  try { await track(id); openTrade(id, trigger) } catch (e) { setRecordError(errorMessage(e)) }
 };
 const recoverEntered = async () => { const hash = hashInput.trim(); if (!activeId || !/^0x[0-9a-fA-F]{64}$/.test(hash)) { setRecordError('Enter the original 32-byte transaction hash.'); return } try { if (readTrackedBuilds(localStorage).find(r => r.id === activeId)?.pending) { setRecordError('Resolve the uncertain wallet request above before reporting a transaction.'); return } await track(activeId, hash); await recover({ id: activeId, txHash: hash }) } catch (e) { setRecordError(errorMessage(e)) } };
 const resolvePending = async (item: TrackedBuild, withHash: boolean) => { const hash = hashInput.trim(); if (withHash && !/^0x[0-9a-fA-F]{64}$/.test(hash)) { setRecordError('Enter the original 32-byte wallet transaction hash.'); return } if (!withHash && !window.confirm('Only clear this warning after checking your wallet and confirming that no transaction was sent. If the outcome is unknown, cancel and keep this warning. Clear it?')) return; try { setTracked(await resolveTrackedSend(localStorage, navigator.locks, item.id, withHash ? hash : undefined)); setRecordError(''); setHashInput(''); setRecoveryMessage(withHash ? `Original ${item.pending} hash saved. ${item.pending === 'approval' ? 'Check it in your wallet; it is not a swap.' : 'Report it from the saved build.'}` : 'Warning cleared after your confirmation that no transaction was sent.') } catch (e) { setRecordError(errorMessage(e)) } };
 const refreshQuotes=()=>{setQuoteRefresh(n=>n+1);setRefresh(n=>n+1)};
 const buyDefault=config?.mode==='trade'?'1':'1000';
 const dataExpiry = Math.min(...(external.data?.offers.flatMap(o=>o.result?[Date.parse(o.result.expiresAt)]:[])||[]),quote ? Date.parse(quote.expiresAt):Infinity);
 useEffect(()=>{
   if(config?.mode!=='data'||page!=='/compare'||!Number.isFinite(dataExpiry)||quoting||external.loading||!!quoteError||invalidAmount)return;
   const tick=()=>{if(!document.hidden && Date.now()>=dataExpiry-4000)setQuoteRefresh(n=>n+1)};
   const timer=setTimeout(tick,Math.max(1500,dataExpiry-Date.now()-3900));
   document.addEventListener('visibilitychange',tick);
   return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',tick)};
 },[dataExpiry,config,page,quoting,external.loading,quoteError,invalidAmount,quoteKey]);
 const amountError = badSize ? 'Use up to '+(config?.maxTradeUsd??5000)+' with at most '+(side==='buy'?6:18)+' decimal places.' : quoteAmount && invalidAmount ? 'Enter a positive decimal amount.' : quoteError?.field ? quoteError.message : '';
 const exactOutput = selected ? (side === 'buy' ? rawUnits(selected.expectedOutRaw, selected.decimals) : decimal(selected.expectedNetUsd)) : '—';
 const approvals = page === '/receipts' ? tracked.filter(r => r.approvalHash) : [];
 const currentRecord = record?.build.buildId === activeId ? record : null;
 const currentReceipt = receipt?.body.buildId === activeId ? receipt : null;
 const activeTracked = tracked.find(r => r.id === activeId);
 const status = currentRecord ? tradeStatus(currentRecord, verification === true ? currentReceipt : null) : '';
 const requested = currentRecord && !currentReceipt && !recordLoading ? requestedTrade(currentRecord.build, config, assets) : null;
 const activity = <RecentActivity tracked={tracked} assets={assets} config={config} compact={page === ''} onOpen={openTrade} latest={record} />;
 return <div className={page==='/compare'?'console compare-workspace':'console'}><aside ref={sidebarRef} id="workspace-sidebar" role={mobile && menu ? 'dialog' : undefined} aria-modal={mobile && menu ? true : undefined} aria-label={mobile && menu ? 'Workspace navigation' : undefined} inert={mobile && !menu} className={`sidebar ${menu ? 'sidebar-open' : ''}`}><Brand /><button className="sidebar-close circle" onClick={() => setMenu(false)} aria-label="Close sidebar"><X size={18} /></button><div className="workspace-label"><span className="tiny-dot" />PERSONAL WORKSPACE</div><nav aria-label="Console navigation">{nav.map(([path, label, Icon]) => <a key={path} className={page === path ? 'active' : ''} href={'/dashboard' + path} onClick={() => setMenu(false)}><Icon size={17} />{label}{label === 'Watchlist' && <span className="nav-count">{watch.length}</span>}</a>)}</nav><div className="sidebar-bottom"><a className="sidebar-docs" href="/docs"><img src="/media/mascot.png" width={20} height={20} alt="" />Documentation <ArrowUpRight size={12} /></a><a href="/"><ArrowLeft size={16} />Back to website</a><span className="sidebar-foot">KERB AGENTS / CONSOLE</span></div></aside>
  <div className="console-main" inert={mobile && menu}><header className="console-header"><div><button ref={sidebarTriggerRef} className="sidebar-toggle circle" onClick={() => setMenu(!menu)} aria-label="Open sidebar" aria-expanded={menu} aria-controls="workspace-sidebar"><Menu size={18} /></button><span>Workspace</span><span className="breadcrumb-divider">/</span><strong>{page === '/watchlist' ? 'Watchlist' : page === '/receipts' ? 'Receipts' : page === '/compare' ? 'Compare' : 'Overview'}</strong></div><div className="header-actions">{page==='/compare'&&config?.mode==='data'&&<span className="read-mode"><LockKeyhole size={13}/> View only</span>}{config?.mode === 'trade' && <WalletControl lifecycle={lifecycle} view={walletView} open={walletOpen} onOpenChange={setWalletOpen} />}</div></header>
   <main id="main" className="dashboard-content"><div className="dashboard-intro world-banner compact-banner"><img className="dashboard-border-art" src="/media/border-corner-v2.png" alt="" /><div><h1>{page === '/receipts' ? <>Trade <em>receipts</em></> : page === '/watchlist' ? <>Your <em>watchlist</em></> : page === '/compare' ? <>Compare <em>issuers</em></> : <>Browse <em>markets</em></>}</h1><p>{page === '/receipts' ? 'Check the outcome of your trades.' : page === '/watchlist' ? 'Revisit your saved stocks.' : page === '/compare' ? 'See what the same amount gets you from each issuer.' : 'Pick an asset to compare live quotes.'}</p></div><div className="dashboard-mascot"><Scene name="mission" /></div></div>
    {(configError || catalogError || (config?.mode === 'data' && page!=='/compare') || !config) && <div className="sample-notice" role="status"><Info size={13} aria-hidden="true" /><span>{configError || (config?.mode === 'data' ? 'Market information only. Trading is unavailable.' : catalogError || 'Connecting…')}</span>{(configError || catalogError) && <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button>}</div>}
    <div className="dashboard-notices">
     {notice && <p className="notice" role="alert">{notice}</p>}
     {page === '/compare' && boardError && <p className="notice" role="status">{boardError} <Button variant="outline" size="sm" onClick={() => window.location.reload()}>Reload market</Button></p>}
     {page === '/compare' && tracked.some(r => r.pending) && <p className="notice" role="alert">A wallet request is unresolved. <a href="/dashboard/receipts">Check it in Receipts</a> before sending again.</p>}
     {page === '/receipts' && !activeId && recoveryMessage && <p className="notice" role="status">{recoveryMessage}</p>}
     {page === '/receipts' && tracked.filter(r => r.pending).map(r => <section className="panel layer-frame rules-list" key={`pending-${r.id}`}><h3>{r.pending === 'approval' ? 'Token approval' : 'Trade'} status unknown</h3><p>Check your wallet before sending again. If the transaction was sent, save its original hash below.</p><label className="field-label" htmlFor={`pending-${r.id}`}>Original transaction hash</label><div className="recovery-action-row"><input id={`pending-${r.id}`} value={hashInput} onChange={e => setHashInput(e.target.value)} placeholder="0x…" /><Button size="sm" onClick={() => void resolvePending(r, true)}>Save original hash</Button></div><Button variant="outline" size="sm" onClick={() => void resolvePending(r, false)}>I checked: nothing was sent</Button><p>Reference: {r.id}</p></section>)}
    </div>
    {page === '/receipts' ? <section className="panel layer-frame receipts-panel">
     <div className="panel-heading"><h2>Recent activity</h2></div>
     {tracked.length > 0 ? activity :
      <div className="empty-state"><Receipt size={30} aria-hidden="true" /><h3>No trades on this device yet</h3><Button asChild variant="outline"><a href="/dashboard/compare">Compare stocks</a></Button></div>}
     {!activeId && recordError && <p className="field-error" role="alert">{recordError}</p>}
     <details className="dashboard-disclosure">
      <summary>Find a missing trade</summary>
      <label className="field-label" htmlFor="record-id">Trade reference</label><div className="recovery-action-row"><input id="record-id" value={recordId} onChange={e => setRecordId(e.target.value)} placeholder="Enter the trade reference" /><Button size="sm" onClick={event => openId(event.currentTarget)}>Find trade</Button></div>
     </details>
     {approvals.length > 0 && <details className="dashboard-disclosure"><summary>Saved token approvals</summary><p>These approvals are not trades. Check them in your wallet.</p><ul>{approvals.map(r => <li key={r.id}>{r.approvalHash} · {r.id}</li>)}</ul></details>}
    </section> : catalogError ? <div className="empty-state layer-frame" role="alert"><h2>Market catalog unavailable.</h2><p>{catalogError}</p></div> : !assets ? <div className="empty-state layer-frame" role="status">Loading stocks…</div> : page === '' ? <Overview assets={universe} board={board} boardError={boardError} boardLoading={boardLoading} watch={watch} activity={tracked.length ? activity : null} toggleWatch={toggleWatch} /> : page === '/watchlist' ? <Watchlist assets={universe} board={board} boardError={boardError} boardLoading={boardLoading} watch={watch} toggleWatch={toggleWatch} /> : invalidReview ? <div className="empty-state layer-frame" role="alert"><h2>Can’t open this draft</h2><p>Check the link or start a new comparison.</p><Button asChild><a href="/dashboard/compare">Browse assets</a></Button></div> : invalidQuery ? <div className="empty-state layer-frame"><Search size={30} /><h2>Ticker not available.</h2><p>We couldn’t find {query}.</p><Button asChild><a href="/dashboard/compare">Browse supported tickers <ArrowRight size={15} /></a></Button></div> : asset ? <>
     {draft && <p className="draft-notice" role="status"><strong>Original draft</strong> {draft.side === 'buy' ? 'Buy with ' + draft.amount + ' USDG' : 'Sell ' + draft.amount + ' shares'} · {draft.ticker} · {issuerName(draft.issuer)}. Check the latest price and fees. Nothing was sent.</p>}
     <CompareControls asset={asset} assets={universe} watch={watch} onStar={toggleWatch}
      onPick={t=>{setChoice(null);setMaxSell(null);setMore(false);setTab('Issuers');navigate('/dashboard/compare?ticker='+encodeURIComponent(t))}}
      side={side} onSide={s=>{setChoice(null);setMaxSell(null);setAmount(s==='sell'?'1':buyDefault);setSide(s)}}
      amount={quoteAmount} unit={unit} onAmount={value=>{setMaxSell(current=>current?{...current,seed:null}:null);setAmount(value)}}
      loading={quoting||external.loading} refresh={refreshQuotes} error={amountError}/>
     <div className="dashboard-grid">
      <ComparisonAnalysis asset={asset} quote={quote} reference={reference} selectedId={comparing?'':selectedId}
       onSelect={id=>{setChoice(null);selectRoute(id)}} loading={quoting} error={quoteError?.message || ''} priceLoading={boardLoading} expired={expired}
       other={{...external,active:outside?.address??picked,pick:address=>setChoice({key:ticker,address}),now}} side={side} unit={unit} />
      {!extra&&<details key={ticker} open={more} onToggle={e=>setMore(e.currentTarget.open)} className="panel layer-frame issuer-panel dashboard-disclosure">
       <summary>Robinhood Chain · Market details</summary>
       <div className="data-tabs" role="tablist" aria-label="Ticker detail views">{['Issuers', 'Reference marks', 'Rules'].map(t => <button key={t} role="tab" aria-selected={tab === t} aria-controls="ticker-panel" id={'view-' + t.replaceAll(' ', '-')} tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={e => { const views = ['Issuers', 'Reference marks', 'Rules']; let index = views.indexOf(t); if (e.key === 'ArrowRight') index = (index + 1) % views.length; else if (e.key === 'ArrowLeft') index = (index + views.length - 1) % views.length; else if (e.key === 'Home') index = 0; else if (e.key === 'End') index = views.length - 1; else return; e.preventDefault(); setTab(views[index]); document.getElementById('view-' + views[index].replaceAll(' ', '-'))?.focus() }}>{t}</button>)}</div>
       <div role="tabpanel" id="ticker-panel" aria-labelledby={'view-' + tab.replaceAll(' ', '-')}>{tab === 'Issuers' ? <>
        <div className="issuer-labels"><span>Issuer / token</span><span>Network</span><span>Routes</span><span /></div>
        {asset.listings.map(l => { const routes = quote?.routes.filter(r => r.listingId === l.listingId) || []; return <div className="issuer-row" key={l.listingId}><span className="issuer-identity"><IssuerLogo issuer={issuerName(l.issuer)} /><span><strong>{issuerName(l.issuer)}</strong><small>{l.symbol}</small></span></span><span className="chain-tag">Robinhood Chain</span><span className="shares-value">{quoting ? 'Checking…' : quote ? routes.length : '—'}{!l.verified && <small>Token conversion not verified</small>}</span></div> })}
       </> : tab === 'Reference marks' ? <div className="marks-list">
        {reference ? <div><div><strong>{referencePriceLabel(reference.source)}</strong><span>USD per underlying share · {age(reference.generatedAt)}</span></div><strong>${decimal(reference.mid)}</strong></div> : boardLoading ? <p className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />Loading prices…</p> : <p>Reference price unavailable.</p>}
        {quote?.chainlink.map(m => { const symbol = asset.listings.find(l => l.listingId === m.listingId)?.symbol; return <div key={m.listingId}><div><strong>{symbol ? `Chainlink · ${symbol}` : 'Chainlink'}</strong><span>USD per token · {age(m.updatedAt)}</span></div><strong>${decimal(m.price)}</strong></div> })}
       </div> : <div className="rules-list">{!currentDetails ? <p>Loading issuer details…</p> : <><PassportFacts passports={currentDetails.passports} /><div><strong>Eligibility</strong><span>{config?.mode === 'data' ? 'Trading is unavailable.' : eligibilityMessage(eligibility, eligibilityError, !!config?.routingEnabled, !!wallet)}</span></div></>}</div>}
        {currentDetails && <MarketContext history={history?.ticker === ticker ? history : null} depth={currentDetails.depth} actions={currentDetails.actions} />}
       </div></details>}
      <aside className="route-panel panel layer-frame"><div className="panel-heading"><h2>{outside?.issuer??(selected?issuerName(selected.issuer):'Quote details')}</h2></div>
       <Access key={ticker} eligibility={eligibility} external={comparing} error={eligibilityError} trade={config?.mode==='trade'}/>
       {comparing ? outside ? <OtherDetails offer={outside} unit={unit} now={now} buy={side==='buy'}/> : <p className="quote-status">{external.loading?'Checking prices…':invalidAmount?'Enter an amount.':'Select an available quote or refresh.'}</p> : <>
       {side === 'sell' && config?.mode === 'trade' && <SellBalances key={ticker} asset={asset} wallet={wallet} config={config} passports={currentDetails?.passports ?? null} prices={boardRow(board, ticker)?.listings} referencePrice={reference?.mid ?? null} refresh={balanceRefresh} quote={client.quote} onMax={(listingId, result) => {
        const current = requestRef.current;
        if (!wallet || current.wallet !== wallet || current.key !== quoteKey || current.refresh !== quoteRefresh || current.page !== '/compare') return;
        setMaxSell({ wallet, ticker, listingId, seed: { ...result, refresh: quoteRefresh } });
        setAmount(result.amount);
       }} />}
       {sellTarget && <div className="sell-target"><p className="amount-hint" role="status">Selling {sellTarget.symbol} · {issuerName(sellTarget.issuer)}.{sellSeed?.limited && <> Limited to ${config?.maxTradeUsd} per trade.</>}</p><Button type="button" variant="ghost" size="sm" onClick={() => { setMaxSell(null); setAmount('') }}>Compare all issuers</Button></div>}

       <div className="receive-box">
        <span>Estimated output <small>Robinhood Chain</small></span>
        <strong className="estimated-output" title={exactOutput}>{compactDecimal(exactOutput, 8)} {selected && <small>{side === 'buy' ? selected.symbol : 'USDG'}</small>}</strong>
        {selected && side === 'buy' && <p>Equivalent to {shareEquivalent(selected.expectedShares, ticker)}</p>}
       </div>
       {quote && (quoting || quoteError || expired) && <p className="quote-status" role="status">{quoting ? 'Refreshing quote…' : quoteError ? 'Refresh failed. The previous quote cannot be used.' : 'Quote expired. Refresh it to continue.'}</p>}
       {quote && quoteState?.chooseAgain && <p role="status">That route is no longer available. Choose another route.</p>}
       {selected?.flags.map(flag => <p className="route-disclaimer" role="status" key={flag}>{quoteFlagMessage(flag)}</p>)}
       {quoteError && !quoteError.field && <p className="field-error" role="alert">{quoteError.message}</p>}
       {(expired || quoteError?.retry || (quote && quoteError) || eligibilityError) && <Button variant="outline" disabled={buildOpen} onClick={() => { setQuoteRefresh(n => n + 1); setRefresh(n => n + 1) }}>{eligibilityError ? 'Refresh quote and eligibility' : 'Refresh quote'}</Button>}
       {config?.mode === 'trade' && <>{(!eligibility?.canTrade || !wallet || !config.routingEnabled || eligibilityError) && <div className="eligibility-result refused" role="status"><Info size={14} aria-hidden="true" /><p>{eligibilityMessage(eligibility, eligibilityError, config.routingEnabled, !!wallet)}</p></div>}<Button className="build-button" disabled={invalidAmount || !selected || !quote || quoting || !!quoteError || expired || !config.routingEnabled || !eligibility?.canTrade} onClick={() => { if (!quote || !Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= Date.now()) { setNow(Date.now()); return } setBuildOpen(true) }}>Review route <ArrowUpRight size={15} /></Button></>}
       {quote && <><details className="dashboard-disclosure market-disclosure"><summary>Quote details and risks</summary>
        {selected && <dl className="quote-details"><div><dt>Quote time</dt><dd>{new Date(quote.createdAt).toLocaleTimeString()}</dd></div><div><dt>Exact estimated output</dt><dd>{exactOutput} {side === 'buy' ? selected.symbol : 'USDG'}</dd></div><div><dt>Minimum received</dt><dd>{side === 'buy' ? `${rawUnits(selected.minOutRaw, selected.decimals)} ${selected.symbol}` : `${decimal(selected.minNetUsd)} USDG`}</dd></div><div><dt>Kerb fee</dt><dd>{decimal(selected.kerbFee.usd)} USDG</dd></div><div><dt>Estimated network fee</dt><dd>{decimal(selected.gas.eth)} ETH{selected.gas.usd !== null && ` · ${decimal(selected.gas.usd)} USD`}</dd></div><div><dt>Route</dt><dd>{selected.routeLabel}</dd></div><div><dt>Price tolerance</dt><dd>{quote.slippageBps / 100}%</dd></div><div><dt>Shares per token</dt><dd>{decimal(selected.sharesPerToken)}</dd></div><div><dt>Quote expires</dt><dd><time dateTime={quote.expiresAt}>{new Date(quote.expiresAt).toLocaleTimeString()}</time></dd></div></dl>}
        {quote.disclosures.map(d => <p key={d}>{d}</p>)}
       </details></>}</>}</aside></div></> : <div className="empty-state layer-frame">No stocks are available.</div>}
    <div className="console-bottom"><span><span className="tiny-dot" />YOUR KEYS STAY YOURS</span><a href="/docs#rules">Read the rules <ArrowUpRight size={12} /></a></div></main></div>
  {activeId && <Dialog open onOpenChange={open => {
   if (open) return;
   setActiveId('');
   setRecordError('');
   setHashInput('');
   setRecoveryMessage('');
   requestAnimationFrame(() => receiptTriggerRef.current?.focus());
  }} title={currentReceipt ? 'Trade receipt' : 'Trade details'} description={currentReceipt ? 'Amounts and fees for this trade.' : 'Check the status of your trade.'}>
   {recordError && <p className="field-error" role="alert">{recordError}</p>}
   {recoveryMessage && <p role="status">{recoveryMessage}</p>}
   {recordLoading ? <p role="status">Checking trade status…</p> : currentReceipt ?
    <ReceiptDetails receipt={currentReceipt} config={config} assets={assets} verification={verification} allowSuccess={status === 'Trade settled'} /> :
    currentRecord && <>
     {requested && <div className="trade-summary">
      <div className="trade-summary-heading"><AssetLogo ticker={requested.ticker} /><div><h3>{requested.title}</h3><small>{requested.subtitle}</small></div></div>
      <p>{requested.amount}</p>
     </div>}
     <p role="status">{status}. No receipt is available yet.</p>
    </>}
   <div className="receipt-actions">
    {currentReceipt && <Button onClick={() => exportRecord(currentReceipt, currentReceipt.id)}>Download receipt <Download size={14} /></Button>}
    {status !== 'Trade settled' && <Button variant="outline" disabled={recordLoading} onClick={() => setRefresh(n => n + 1)}>Refresh status</Button>}
   </div>
   {config?.mode === 'trade' && !currentReceipt && !recordLoading && <details className="dashboard-disclosure">
    <summary>Recover an interrupted trade</summary>
    {activeTracked?.txHash && <Button variant="outline" size="sm" onClick={() => recover(activeTracked)}>Report saved hash</Button>}
    <p>Use the original transaction hash from your wallet. Do not send again.</p>
    <label className="field-label" htmlFor="recovery-hash">Original transaction hash</label><div className="recovery-action-row"><input id="recovery-hash" value={hashInput} onChange={e => setHashInput(e.target.value)} placeholder="0x…" /><Button size="sm" onClick={recoverEntered}>Save and report</Button></div>
   </details>}
  </Dialog>}
  {config && quote && selected && <TradeDialog key={`${quote.quoteId}:${selected.routeId}`} open={buildOpen} onOpenChange={open => { setBuildOpen(open); if (!open && side === 'sell') setBalanceRefresh(n => n + 1) }} config={config} assets={assets} quote={quote} route={selected} wallet={wallet} onWallet={onWallet} onConnect={() => { setBuildOpen(false); setWalletOpen(true) }} onTracked={track} />}
 </div>;
}
