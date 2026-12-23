import { localize } from './locale';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, LoaderCircle, ChartNoAxesCombined, ChevronDown } from 'lucide-react';
import { customer as client, isMainTradingSite } from './customer';
import { verifyReceipt, type ApiConfig, type Asset, type Quote, type Eligibility, type BuildStatusResponse, type SignedReceipt, type PassportsResponse, type Depth, type CorporateActionsResult } from '../../src/client';
import { navigate } from './App';
import { Overview, Watchlist } from './dashboard/Overview';
import { Baskets, BasketQueueBar } from './dashboard/Baskets';
import { AfterHoursTape } from './dashboard/AfterHoursTape';
import { ReferenceDetail } from './dashboard/ReferenceDetail';
import { MarketAlerts, useAlertStore } from './dashboard/MarketAlerts';
import { needsAlertBoard } from './dashboard/alertRules';
import { needsIssuerBoard, readStartupConfig } from './dashboard/marketRequests';
import { findReference, referenceAssets, ReferenceContext, useReferenceCatalog } from './dashboard/references';
import { Access, CompareControls, OtherDetails, allAssets, useOtherMarkets } from './dashboard/Markets';
import { parseReview, type Review } from '../../src/markets/review';
import { extraAssets, offerKey, resolveMarket } from '../../src/markets/model';
import { SelectedOffer } from './dashboard/SelectedOffer';
import { PriceRanking } from './dashboard/PriceRanking';
import { ComparisonAnalysis } from './dashboard/ComparisonAnalysis';
import { TradeDialog } from './dashboard/TradeDialog';
import { PendingRecovery } from './dashboard/PendingRecovery';
import { ReceiptDetails } from './dashboard/ReceiptDetails';
import { Receipts, RecentActivity, requestedTrade, tradeStatus } from './dashboard/RecentActivity';
import { SellBalances } from './dashboard/SellBalances';
import { Dialog } from './components/ui/dialog';
import { type WalletSession } from './wallet';
import { type WalletLifecycle, type WalletView } from './wallet-lifecycle';
import { WalletControl } from './components/WalletControl';
import { AssetLogo, IssuerLogo } from './components/AssetLogo';
import { oldPrice, referenceStatus, useBoardClock } from './dashboard/priceAvailability';
import { useLandingBoard as useMarketBoard } from './components/LandingComparison';
import { ConsoleHeader, ConsoleFooter } from './dashboard/ConsoleFrame';
import { Button } from './components/ui/button';
import { readLocal, saveLocal, readTrackedBuilds, updateTrackedBuildLocked, isTransactionHash } from './storage';
import { age, boardRow, decimal, errorMessage, exportRecord, findAsset, rawUnits, type TrackedBuild } from './live';
import { MarketContext, PassportFacts } from './dashboard/MarketContext';
import { usePriceWindow } from './dashboard/HistoryRanges';
import { compactDecimal, eligibilityMessage, issuerName, quoteFailure, quoteFlagMessage, quoteRefusalMessage, referencePriceLabel, shareEquivalent, type QuoteFailure } from './dashboard/presentation';
import { matchingRoute } from './dashboard/quoteRefresh';

type Details = { ticker: string, passports: PassportsResponse | null, depth: Depth | null, actions: CorporateActionsResult | null };
type MaxSell = { wallet: WalletSession; ticker: string; listingId: string; seed: { amount: string; quote: Quote; limited: boolean; refresh: number } | null };
export type CompareQuoteState = { key: string, refresh: number, value: Quote | null, selectedId: string, loading: boolean, error: QuoteFailure | null, chooseAgain: boolean, unavailableIssuer?: string };
export function quoteForContext(state: CompareQuoteState | null, key: string): Quote | null {
 return state?.key === key ? state.value : null;
}
export function completeCompareQuote(state: CompareQuoteState, key: string, refresh: number, value: Quote, draft?: Review | null): CompareQuoteState {
 if (state.key !== key || state.refresh !== refresh) return state;
 if (draft && !state.value) {
  const requested = value.routes.find(r => r.issuer === draft.issuer && r.token.toLowerCase() === draft.token.toLowerCase());
  return { ...state, value, selectedId: requested?.routeId ?? '', loading: false, error: null, chooseAgain: !requested, unavailableIssuer: requested ? undefined : draft.issuer };
 }
 const selected = state.value?.routes.find(route => route.routeId === state.selectedId);
 const match = selected ? matchingRoute(value.routes, selected) : null;
 return { ...state, value, selectedId: state.value ? (match?.routeId || '') : (value.routes[0]?.routeId || ''), loading: false, error: null, chooseAgain: selected ? !match : state.chooseAgain,
  unavailableIssuer: selected ? (match ? undefined : selected.issuer) : state.unavailableIssuer };
}
export function reselectionMessage(quote: Quote | null, issuer?: string) {
 if (issuer && quote?.routes.some(route => route.issuer === issuer)) return `${issuerName(issuer)} has new prices. Select an offer to continue.`;
 return `${issuer ? issuerName(issuer) : 'That route'} is unavailable. Refresh or choose another offer.`;
}
export function Dashboard({ url, wallet, onWallet, lifecycle, walletView }: { url: string, wallet: WalletSession | null, onWallet: (wallet: WalletSession | null, expected: WalletSession | null) => void, lifecycle: WalletLifecycle, walletView: WalletView }) {
 const review = parseReview(url);
 const draft = review === 'invalid' ? null : review;
 const query = new URLSearchParams(url.split('?')[1] || '').get('ticker');
 const page = url.split('?')[0].replace('/dashboard', '') || '';
 const [assets, setAssets] = useState<Asset[] | null>(null), [config, setConfig] = useState<ApiConfig | null>(null);
 const [catalogError, setCatalogError] = useState(''), [configError, setConfigError] = useState('');
 const [amount, setAmount] = useState(draft?.amount ?? '1000'), [side, setSide] = useState<'buy' | 'sell'>(draft?.side ?? 'buy');
 const [maxSell, setMaxSell] = useState<MaxSell | null>(null), [balanceRefresh, setBalanceRefresh] = useState(0);
 const [quoteState, setQuoteState] = useState<CompareQuoteState | null>(null), [quoteRefresh, setQuoteRefresh] = useState(0), [refresh, setRefresh] = useState(0);
 const [details, setDetails] = useState<Details | null>(null), [tab, setTab] = useState('Issuers'), [now, setNow] = useState(Date.now());
 const [eligibilityState, setEligibilityState] = useState<{ wallet: WalletSession | null, refresh: number, value: Eligibility | null, error: string } | null>(null);
 const eligibility = eligibilityState && eligibilityState.wallet === wallet && eligibilityState.refresh === refresh ? eligibilityState.value : null, eligibilityError = eligibilityState && eligibilityState.wallet === wallet && eligibilityState.refresh === refresh ? eligibilityState.error : '';
 const [walletOpen, setWalletOpen] = useState(false), [buildOpen, setBuildOpen] = useState(false);
 const [notice, setNotice] = useState('');
 const [watch, setWatch] = useState<string[]>(() => readLocal('kerb-watchlist', [], (v): v is string[] => Array.isArray(v) && v.every(t => typeof t === 'string')));
 const [choice,setChoice] = useState<{key:string;id:string}|null>(null);
 const [more,setMore] = useState(false);
 const [quoteOpen, setQuoteOpen] = useState(false);
 useEffect(() => { setQuoteOpen(false) }, [page, query, side]);
 const [tracked, setTracked] = useState<TrackedBuild[]>(() => { try { return readTrackedBuilds(localStorage) } catch { return [] } });
 const [recordId, setRecordId] = useState(''), [hashInput, setHashInput] = useState(''), [activeId, setActiveId] = useState(''), [record, setRecord] = useState<BuildStatusResponse | null>(null), [receipt, setReceipt] = useState<SignedReceipt | null>(null), [recordError, setRecordError] = useState(''), [recoveryMessage, setRecoveryMessage] = useState(''), [verification, setVerification] = useState<boolean | string | null>(null), [recordLoading, setRecordLoading] = useState(false);
 const activeRef = useRef(activeId);
 activeRef.current = activeId;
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
 const universe = useMemo(() => allAssets(assets || []), [assets]);
 // Never mix reference-only instruments into the assets used by quotes, wallets or receipts.
 const hasCatalog = config?.mode === 'data' || (config?.mode === 'trade' && isMainTradingSite());
 const catalog = useReferenceCatalog(hasCatalog && page !== '/receipts');
 const references = useMemo(() => referenceAssets(universe, catalog.data), [universe, catalog.data]);
 const directory = useMemo(() => [...universe, ...references], [universe, references]);
 const canonical = query ? resolveMarket(query,(assets||[]).map(a=>a.ticker)) : assets?.[0]?.ticker;
 const candidate = assets ? findAsset(universe, canonical ?? query) : undefined;
 const invalidReview = review === 'invalid' || (draft && assets && (candidate?.ticker !== draft.ticker || !candidate.listings.some(l=>l.issuer===draft.issuer && l.address.toLowerCase()===draft.token.toLowerCase())));
 const asset = invalidReview ? undefined : candidate, ticker = asset?.ticker || '';
 const extra = extraAssets.find(a=>a.ticker===ticker);
 const unit = extra?.unit ?? 'share';
 const referenceAsset = !candidate && !invalidReview && !draft && assets ? findReference(references, query) : undefined;
 const invalidQuery = !!assets && !!query && !asset && !referenceAsset;
 const waitingForReferences = !config ? !configError : hasCatalog && !catalog.data && !catalog.feed.failed;
 const alerts = useAlertStore();
 const showIssuerBoard = needsIssuerBoard(page, ticker, assets, watch, directory, waitingForReferences, config?.mode) ||
   (page !== '/receipts' && needsAlertBoard(directory, alerts.state.rules));
 const {board: liveBoard, refreshFailed, retry: refreshBoard, refreshing: boardRefreshing} = useMarketBoard(showIssuerBoard);
 const board = liveBoard ?? null;
 const boardNow = useBoardClock(board);
 const boardLoading = showIssuerBoard && liveBoard === undefined;
 const boardError = board && (oldPrice(board.asOf, boardNow) || refreshFailed)
   ? 'Robinhood Chain prices are out of date.' : refreshFailed ? 'Robinhood Chain prices unavailable.' : '';
 const directoryBoard = { board, boardError, boardLoading, refreshBoard, boardRefreshing };
 const sellTarget = side === 'sell' && maxSell && maxSell.wallet === wallet && maxSell.ticker === ticker ? asset?.listings.find(listing => listing.listingId === maxSell.listingId) : undefined;
 const sellSeed = sellTarget ? maxSell?.seed : null;
 const quoteAmount = maxSell && !sellTarget ? '' : amount;
 const quoteKey = `${ticker}|${side}|${quoteAmount}${sellTarget ? `|${sellTarget.listingId}` : ''}`;
 const quote = quoteForContext(quoteState, quoteKey);
 const badSize = Number(quoteAmount)>(config?.maxTradeUsd??5000) || (quoteAmount.split('.')[1]?.length??0)>(side==='buy'?6:18);
 const invalidAmount = badSize || quoteAmount.length>32 || !/^\d+(\.\d+)?$/.test(quoteAmount) || !/[1-9]/.test(quoteAmount);
 const quoting = !extra && page === '/compare' && !!ticker && !invalidAmount && (!quoteState || quoteState.key !== quoteKey || quoteState.refresh !== quoteRefresh || quoteState.loading);
 const quoteError = quoteState?.key === quoteKey ? quoteState.error : null;
 const selectedId = quoteState?.key === quoteKey ? quoteState.selectedId : '';
 const requestRef = useRef({ key: quoteKey, refresh: quoteRefresh, page, wallet }); requestRef.current = { key: quoteKey, refresh: quoteRefresh, page, wallet };
 const selectRoute = (id: string) => setQuoteState(state => state && state.key === quoteKey ? { ...state, selectedId: id, chooseAgain: false, unavailableIssuer: undefined } : state);
 const currentRow = boardRow(board, ticker);
 const reference = quote?.reference ?? currentRow?.reference ?? null;
 const waitingForPrice = !reference && (boardLoading || quoting);
 const priceStatus = referenceStatus(reference, quote?.reference ? quote.routes : currentRow?.listings ?? [], boardNow,
   quote?.reference ? !!quoteError : !!boardError);
 const displayReference = priceStatus ? null : reference;
 const displayedStatus = extra || invalidAmount || waitingForPrice ? null : priceStatus;
 const external = useOtherMarkets(ticker,side,quoteAmount,quoteRefresh,page==='/compare' && !!ticker && !invalidAmount && !sellTarget);
 const picked = choice?.key===ticker && !sellTarget ? choice.id : '';
 const outside = external.data?.offers.find(o=>offerKey(o)===picked) ?? (extra && !picked ? external.data?.offers.find(o=>o.result) : undefined);
 const comparing = !!extra || !!picked;
 const selected = comparing || invalidAmount ? null : quote?.routes.find(r => r.routeId === selectedId) || null;
 const expired = !!quote && (!Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= now);
 const unavailableIssuer = !comparing && quoteState?.key === quoteKey ? quoteState.unavailableIssuer : undefined;
 const quoteBlocked = !quote || expired || !!quoteError || invalidAmount;
 const priced = quoteBlocked ? null : selected;
 const unresolved = tracked.some(item => item.pending);
 const reviewAllowed = config?.mode === 'trade' && !!config.routingEnabled && !!eligibility?.canTrade &&
   !!wallet && wallet.chainId === config.chainId && !unresolved && !quoting && !!priced;
 const currentDetails = details?.ticker === ticker ? details : null;
 useEffect(() => { let active = true; client.assets().then(v => { if (active) setAssets(v.tickers) }).catch(() => { if (active) setCatalogError('Reload the market to try again.') }); readStartupConfig().then(v => { if (active) { setConfig(v); if(!draft && v.mode==='trade') setAmount(current=>current==='1000'?'1':current) } }).catch(() => { if (active) setConfigError('Unable to connect. Reload the market to try again.') }); return () => { active = false } }, []);
 useEffect(() => { const sync = () => { try { setTracked(readTrackedBuilds(localStorage)) } catch (e) { setNotice(`Tracked builds unavailable: ${errorMessage(e)}. Do not send until recovery storage is available.`) } }; sync(); const changed = (event: StorageEvent) => { if (event.key === null || event.key === 'kerb-builds-v1') sync(); if (event.key === null || event.key === 'kerb-watchlist') setWatch(readLocal('kerb-watchlist', [], (v): v is string[] => Array.isArray(v) && v.every(t => typeof t === 'string'))) }; window.addEventListener('storage', changed); return () => window.removeEventListener('storage', changed) }, []);
 useEffect(() => {
  if (page !== '/compare' || !ticker) return;
  setNow(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  return () => clearInterval(timer);
 }, [page, ticker]);
 useEffect(() => {
  const target = asset ?? referenceAsset;
  if (query && !page && target) navigate('/dashboard/compare?ticker=' + encodeURIComponent(target.ticker));
 }, [query, page, asset, referenceAsset]);
 useEffect(() => { setBuildOpen(false) }, [page, quoteKey, quoteRefresh, selectedId, wallet, comparing]);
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
  setQuoteState(state => ({ key: quoteKey, refresh: quoteRefresh, unavailableIssuer: state?.key === quoteKey ? state.unavailableIssuer : undefined, value: state?.key === quoteKey ? state.value : null, selectedId: state?.key === quoteKey ? state.selectedId : '', loading: true, error: state?.key === quoteKey ? state.error : null, chooseAgain: state?.key === quoteKey ? state.chooseAgain : false }));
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
 const chart = usePriceWindow(page === '/compare' && more && !extra ? ticker : '', '1H');
 useEffect(() => { if (!config || page !== '/compare' || !ticker || extra) return; const controller = new AbortController(); let active = true; client.eligibility(wallet?.address, controller.signal).then(value => { if (active) setEligibilityState({ wallet, refresh, value, error: '' }) }).catch(() => { if (active && !controller.signal.aborted) setEligibilityState({ wallet, refresh, value: null, error: 'Unable to check eligibility. Refresh and try again.' }) }); return () => { active = false; controller.abort() } }, [config, wallet, refresh, page, ticker, extra]);
 useEffect(() => {
  if (!activeId || !config) return;
  if (config.mode === 'data') {
    setRecord(null); setRecordLoading(false);
    return;
  }
  let active = true;
  setRecord(null); setReceipt(null); setVerification(null); setRecordError(''); setRecordLoading(true);
  client.buildStatus(activeId).then(async result => {
   if (!active) return;
   setRecord(result);
   if (!tracked.some(item => item.id === activeId)) {
    try { await track(activeId); }
    catch { if (active) setRecordError('Could not save this reference on this device.'); }
   }
   if (result.receipt) {
    const exact = await client.receipt(result.receipt.id);
    if (exact.body.buildId !== activeId) throw new Error('Receipt belongs to a different trade.');
    if (active) setReceipt(exact);
   }
  }).catch(e => {
   if (active) setRecordError(e?.code === 'BUILD_NOT_FOUND' ? 'No trade found. Check the reference and try again.' : errorMessage(e));
  }).finally(() => { if (active) setRecordLoading(false); });
  return () => { active = false; };
 }, [activeId, refresh, config]);
 useEffect(() => { if (!receipt) return; let active = true; setVerification(null); if (!config?.receiptSigner) { setVerification('No signer is available to verify this receipt.'); return } verifyReceipt(receipt, config.receiptSigner).then(ok => { if (active) setVerification(ok) }).catch(() => { if (active) setVerification('Could not verify the receipt. Check the transaction in your wallet.') }); return () => { active = false } }, [receipt, config?.receiptSigner]);
 const toggleWatch = (t: string) => { const next = watch.includes(t) ? watch.filter(x => x !== t) : [...watch, t]; setWatch(next); if (!saveLocal('kerb-watchlist', next)) setNotice('Storage is unavailable. Your watchlist will last for this visit only.') };
 const track = async (id: string, txHash?: string, kind: 'approval' | 'swap' = 'swap') => { setTracked(await updateTrackedBuildLocked(localStorage, navigator.locks, id, txHash ? (kind === 'approval' ? { approvalHash: txHash } : { txHash }) : {})) };
 const recover = async (item: TrackedBuild) => {
  if (!item.txHash || !isTransactionHash(item.txHash)) { setRecoveryMessage('No valid transaction hash is saved for this trade.'); return }
  setRecoveryMessage('');
  const owner = item.id;
  try {
   const result = await client.report(item.id, item.txHash as `0x${string}`);
   if (activeRef.current !== owner) return;
   setRecoveryMessage(result.txHash.toLowerCase() === item.txHash.toLowerCase() ? 'Transaction reported. Check its status.' : 'The reported hash did not match. Check your wallet before taking any action.');
  } catch { if (activeRef.current === owner) setRecoveryMessage('Could not report the transaction. Check your wallet and do not send it again.') }
  finally { if (activeRef.current === owner) setRefresh(n => n + 1) }
 };
 const openId = (trigger: HTMLButtonElement) => {
  const id = recordId.trim();
  if (!id) { setRecordError('Enter a trade reference.'); return; }
  if (!config) { setRecordError('Connect to Kerb before looking up a trade.'); return; }
  if (config.mode === 'data' && !tracked.some(t => t.id === id)) {
    setRecordError('No match on this device. View-only mode can only find saved trades.'); return;
  }
  if (!/^b_[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) && !tracked.some(t => t.id === id)) {
   setRecordError('Use the trade reference starting with b_ from your wallet review.'); return;
  }
  openTrade(id, trigger);
 };
 const recoverEntered = async () => { const hash = hashInput.trim(); if (!activeId || !isTransactionHash(hash)) { setRecordError('Enter the original 32-byte transaction hash.'); return } try { if (readTrackedBuilds(localStorage).find(r => r.id === activeId)?.pending) { setRecordError('Resolve the uncertain wallet request above before reporting a transaction.'); return } await track(activeId, hash); await recover({ id: activeId, txHash: hash }) } catch (e) { setRecordError(errorMessage(e)) } };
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
 const exactOutput = priced && selected ? (side === 'buy' ? rawUnits(selected.expectedOutRaw, selected.decimals) : decimal(selected.expectedNetUsd)) : '—';
 const currentRecord = record?.build.buildId === activeId ? record : null;
 const currentReceipt = receipt?.body.buildId === activeId ? receipt : null;
 const activeTracked = tracked.find(r => r.id === activeId);
 const status = activeTracked?.pending ? 'Wallet status unknown' : currentRecord ? tradeStatus(currentRecord, verification === true ? currentReceipt : null, activeTracked?.txHash) : '';
 const requested = currentRecord && !currentReceipt && !recordLoading ? requestedTrade(currentRecord.build, config, assets) : null;
 const alertTools = page !== '/receipts' && <MarketAlerts store={alerts} assets={directory} board={boardError ? null : board}
    watch={watch} manage={page === '/watchlist'}/>;
 const activity = <RecentActivity tracked={tracked} assets={assets} config={config} compact={page === ''} onOpen={openTrade} latest={record} />;
 return <ReferenceContext.Provider value={catalog.feed}><div className="kerb-desk">
  <ConsoleHeader page={page} config={config}>
    <WalletControl lifecycle={lifecycle} view={walletView} open={walletOpen} onOpenChange={setWalletOpen} />
  </ConsoleHeader>
  <main id="main" className="desk-content">
    <h1 className="sr-only">{page === '/compare' ? localize(referenceAsset ? 'Reference price' : 'Compare issuers') : page === '/baskets' ? localize("Stock Baskets") : page === '/after-hours' ? localize("24/7 Tape") : page === '/watchlist' ? localize("Watchlist") : page === '/receipts' ? localize("Receipts") : localize("Browse markets")}</h1>
    <div className="desk-alerts">
     {page !== '/watchlist' && alertTools}
     {configError && <p role="alert">{configError} <button className="underline" onClick={() => window.location.reload()}>{localize("Reload market")}</button></p>}
     {notice && <p className="notice" role="alert">{notice}</p>}
     {page === '/compare' && !!ticker && boardError && !quote?.reference && !extra && <p className="notice" role="status">{boardError} <Button variant="outline" size="sm" onClick={refreshBoard} disabled={boardRefreshing}>{localize("Refresh prices")}</Button></p>}
     {page === '/compare' && tracked.some(r => r.pending) && <p className="notice" role="alert">{localize("A wallet request is unresolved.")} <a href="/dashboard/receipts">{localize("Check it in Receipts")}</a> {localize("before sending again.")}</p>}
     {page === '/receipts' && !activeId && recoveryMessage && <p className="notice" role="status">{recoveryMessage}</p>}
     {page === '/receipts' && tracked.filter(r => r.pending).map(r => <PendingRecovery
       key={r.id + ':' + r.pending} item={r} onResolved={(items, message) => {
         setTracked(items); setRecordError(''); setRecoveryMessage(message);
       }}/>)}
    </div>
    {page === '/receipts' ? <Receipts tracked={tracked} assets={assets} config={config} onOpen={openTrade} latest={record}
      search={{query: recordId, onQuery: id => { setRecordId(id); setRecordError(''); }, onFind: openId, error: activeId ? '' : recordError}}/> : catalogError ? <div className="empty-state layer-frame" role="alert"><h2>{localize("Market catalog unavailable.")}</h2><p>{catalogError}</p></div> : !assets ? <div className="empty-state layer-frame" role="status">{localize("Loading stocks…")}</div> : page === '' ? <Overview onSave={setWatch} assets={directory} {...directoryBoard} watch={watch} activity={tracked.length ? activity : null} toggleWatch={toggleWatch} /> : page === '/baskets' ? <Baskets assets={assets} {...directoryBoard} config={config} url={url} onNavigate={navigate} /> : page === '/after-hours' ? <AfterHoursTape watch={watch} assets={directory} {...directoryBoard} /> : page === '/watchlist' ? <Watchlist onSave={setWatch} assets={directory} alertTools={alertTools} loadingReferences={waitingForReferences} {...directoryBoard} watch={watch} toggleWatch={toggleWatch} /> : invalidReview ? <div className="empty-state layer-frame" role="alert"><h2>{localize("Can’t open this draft")}</h2><p>{localize("Check the link or start a new comparison.")}</p><Button asChild><a href="/dashboard/compare">{localize("Browse assets")}</a></Button></div> :
      referenceAsset ? <ReferenceDetail key={referenceAsset.ticker} asset={referenceAsset} saved={watch.includes(referenceAsset.ticker)} toggleWatch={toggleWatch} /> :
      invalidQuery && waitingForReferences ? <div role="status" className="empty-state layer-frame">{localize("Checking the market directory…")}</div> :
      invalidQuery && catalog.feed.failed ? <div role="status" className="empty-state layer-frame"><h2>{localize("Reference prices unavailable.")}</h2><button className="desk-outline" onClick={catalog.feed.refresh}>{localize("Retry")}</button></div> :
      invalidQuery ? <div className="empty-state layer-frame"><Search size={30} /><h2>{localize("Ticker not available.")}</h2><p>{localize("We couldn’t find")} {query}.</p><Button asChild><a href="/dashboard/compare">{localize("Browse supported tickers")}</a></Button></div> : asset ? <>
     <BasketQueueBar url={url} onNavigate={navigate} />
     {draft && <p className="draft-notice" role="status"><strong>{localize("Original draft")}</strong> {draft.side === 'buy' ? 'Buy with ' + draft.amount + ' USDG' : 'Sell ' + draft.amount + ' shares'} · {draft.ticker} · {issuerName(draft.issuer)}{localize(". Check the latest price and fees. Nothing was sent.")}</p>}
     <div className="deal-flow">
     <CompareControls reference={displayReference?.mid} priceStatus={displayedStatus} asset={asset} assets={directory} watch={watch} onStar={toggleWatch}
      onPick={t=>{setChoice(null);setMaxSell(null);setMore(false);setTab('Issuers');navigate('/dashboard/compare?ticker='+encodeURIComponent(t))}}
      side={side} onSide={s=>{setChoice(null);setMaxSell(null);setAmount(s==='sell'?'1':buyDefault);setSide(s)}}
      amount={quoteAmount} unit={unit} onAmount={value=>{setMaxSell(current=>current?{...current,seed:null}:null);setAmount(value)}}
      loading={quoting||external.loading} refresh={refreshQuotes} error={amountError}/>
      <ComparisonAnalysis asset={asset} quote={quote} reference={displayReference} selectedId={comparing?'':selectedId}
       onSelect={id=>{setChoice(null);selectRoute(id)}} loading={quoting} error={quoteError?.message || ''} priceLoading={waitingForPrice} statusAnnounced={!!displayedStatus} expired={expired}
       other={{...external,active:outside?offerKey(outside):picked,pick:id=>setChoice({key:ticker,id}),now}} side={side} unit={unit} />
     </div>
     {quoteError && !quoteError.field && !quoteOpen && !quote && <p role="alert" className="field-error">{quoteError.message}</p>}
     {quoteState?.key === quoteKey && quoteState.chooseAgain && !comparing && <p className="notice" role="status">{reselectionMessage(quoteBlocked ? null : quote, unavailableIssuer)}</p>}
     <SelectedOffer route={selected} unavailableIssuer={unavailableIssuer} offer={outside} unit={unit} side={side}
       expired={comparing ? !!outside?.result && !(Date.parse(outside.result.expiresAt) > now) : quoteBlocked}
       trade={config?.mode === 'trade' ? { eligibility, error: eligibilityError, routingEnabled: config.routingEnabled, external: comparing,
        wallet: !!wallet, unresolved, reviewAllowed, expired, quoting } : undefined}
       open={quoteOpen} onToggle={() => setQuoteOpen(open => !open)}/>
      {!extra && !sellTarget && !invalidAmount && !quoteOpen && <PriceRanking key={quoteKey}
       request={{ ticker, amount: quoteAmount, side }} current={{ nativeExpired: expired, quote: quoteBlocked || quoting ? null : quote,
       markets: external.failed || external.loading ? null : external.data }} now={now}/>}
      <aside id="desk-quote" className="route-panel desk-quote" hidden={!quoteOpen}><div className="panel-heading"><h2>{outside?.issuer??(selected?issuerName(selected.issuer):'Quote details')}</h2></div>
       <Access key={ticker} eligibility={eligibility} external={comparing} error={eligibilityError} trade={config?.mode==='trade'}/>
       {comparing ? outside ? <OtherDetails offer={outside} unit={unit} now={now} buy={side==='buy'}/> : <p className="quote-status">{external.loading?localize("Checking prices…"):invalidAmount?localize("Enter an amount."):localize("Select an available quote or refresh.")}</p> : <>
       {side === 'sell' && config?.mode === 'trade' && <SellBalances key={ticker} asset={asset} wallet={wallet} config={config} passports={currentDetails?.passports ?? null} prices={boardRow(board, ticker)?.listings} referencePrice={reference?.mid ?? null} refresh={balanceRefresh} quote={client.quote} onMax={(listingId, result) => {
        const current = requestRef.current;
        if (!wallet || current.wallet !== wallet || current.key !== quoteKey || current.refresh !== quoteRefresh || current.page !== '/compare') return;
        setMaxSell({ wallet, ticker, listingId, seed: { ...result, refresh: quoteRefresh } });
        setAmount(result.amount);
       }} />}
       {sellTarget && <div className="sell-target"><p className="amount-hint" role="status">{localize("Selling")} {sellTarget.symbol} · {issuerName(sellTarget.issuer)}.{sellSeed?.limited && <> {localize("Limited to $")}{config?.maxTradeUsd} {localize("per trade.")}</>}</p><Button type="button" variant="ghost" size="sm" onClick={() => { setMaxSell(null); setAmount('') }}>{localize("Compare all issuers")}</Button></div>}

       <div className="receive-box">
        <span>{localize("Estimated output")} <small>Robinhood Chain</small></span>
        <strong className="estimated-output" title={exactOutput}>{compactDecimal(exactOutput, 8)} {priced && <small>{side === 'buy' ? priced.symbol : 'USDG'}</small>}</strong>
        {priced && side === 'buy' && <p>{localize("Equivalent to")} {shareEquivalent(priced.expectedShares, ticker)}</p>}
       </div>
       {quote && (quoting || (expired && !quoteError)) && <p className="quote-status" role="status">{quoting ? localize("Refreshing quote…") : localize("Quote expired. Refresh it to continue.")}</p>}
       {priced?.flags.map(flag => <p className="route-disclaimer" role="status" key={flag}>{quoteFlagMessage(flag)}</p>)}
       {quoteError && !quoteError.field && !quote && <p className="field-error" role="alert">{quoteError.message}</p>}
       {(expired || quoteError?.retry || (quote && quoteError) || eligibilityError) && <Button variant="outline" disabled={buildOpen} onClick={() => { setQuoteRefresh(n => n + 1); setRefresh(n => n + 1) }}>{eligibilityError ? localize("Refresh quote and eligibility") : localize("Refresh quote")}</Button>}
       {config?.mode === 'trade' && <Button className="build-button" disabled={!reviewAllowed} onClick={() => { if (!reviewAllowed || wallet?.isActive?.() === false || !quote || !Number.isFinite(Date.parse(quote.expiresAt)) || Date.parse(quote.expiresAt) <= Date.now()) { setNow(Date.now()); return } setBuildOpen(true) }}>{localize("Review route")}</Button>}
       {quote && <><div className="dashboard-disclosure market-disclosure">
        {priced && selected && <dl className="quote-details"><div><dt>{localize("Quote time")}</dt><dd>{new Date(quote.createdAt).toLocaleTimeString()}</dd></div><div><dt>{localize("Exact estimated output")}</dt><dd>{exactOutput} {side === 'buy' ? selected.symbol : 'USDG'}</dd></div><div><dt>{localize("Minimum received")}</dt><dd>{side === 'buy' ? `${rawUnits(selected.minOutRaw, selected.decimals)} ${selected.symbol}` : `${decimal(selected.minNetUsd)} USDG`}</dd></div><div><dt>{localize("Kerb fee")}</dt><dd>{decimal(selected.kerbFee.usd)} USDG</dd></div><div><dt>{localize("Estimated network fee")}</dt><dd>{decimal(selected.gas.eth)} ETH{selected.gas.usd !== null && ` · ${decimal(selected.gas.usd)} USD`}</dd></div><div><dt>{localize("Route")}</dt><dd>{selected.routeLabel}</dd></div><div><dt>{localize("Price tolerance")}</dt><dd>{quote.slippageBps / 100}%</dd></div><div><dt>{localize("Shares per token")}</dt><dd>{decimal(selected.sharesPerToken)}</dd></div><div><dt>{localize("Quote expires")}</dt><dd><time dateTime={quote.expiresAt}>{new Date(quote.expiresAt).toLocaleTimeString()}</time></dd></div></dl>}
        {quote.disclosures.map(d => <p key={d}>{d}</p>)}
       </div></>}</>}       {!!quote?.refusals.length && <details className="dashboard-disclosure">
         <summary>{localize("Unavailable options")}</summary>
         {quote.refusals.map(r => <p key={r.listingId + r.code}>{r.symbol}: {quoteRefusalMessage(r.code)}</p>)}
       </details>}
       {unit === 'share' && <p className="desk-assumption">{localize("USDG and USDC are each valued at $1 for comparison.")}</p>}
      </aside>
      {!extra&&<details key={ticker} open={more} onToggle={e=>setMore(e.currentTarget.open)} className="desk-market issuer-panel">
       <summary><ChartNoAxesCombined size={18}/>{localize("Market details")}<ChevronDown size={16}/></summary><div className="desk-market-body"><h3>Robinhood Chain</h3>
       <div className="data-tabs" role="tablist" aria-label={localize("Ticker detail views")}>{['Issuers', 'Reference marks', 'Rules'].map(t => <button key={t} role="tab" aria-selected={tab === t} aria-controls="ticker-panel" id={'view-' + t.replaceAll(' ', '-')} tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)} onKeyDown={e => { const views = ['Issuers', 'Reference marks', 'Rules']; let index = views.indexOf(t); if (e.key === 'ArrowRight') index = (index + 1) % views.length; else if (e.key === 'ArrowLeft') index = (index + views.length - 1) % views.length; else if (e.key === 'Home') index = 0; else if (e.key === 'End') index = views.length - 1; else return; e.preventDefault(); setTab(views[index]); document.getElementById('view-' + views[index].replaceAll(' ', '-'))?.focus() }}>{t}</button>)}</div>
       <div role="tabpanel" id="ticker-panel" aria-labelledby={'view-' + tab.replaceAll(' ', '-')}>{tab === 'Issuers' ? <>
        <div className="issuer-labels"><span>{localize("Issuer / token")}</span><span>{localize("Network")}</span><span>{localize("Routes")}</span><span /></div>
        {asset.listings.map(l => { const routes = quote?.routes.filter(r => r.listingId === l.listingId) || []; return <div className="issuer-row" key={l.listingId}><span className="issuer-identity"><IssuerLogo issuer={issuerName(l.issuer)} /><span><strong>{issuerName(l.issuer)}</strong><small>{l.symbol}</small></span></span><span className="chain-tag">Robinhood Chain</span><span className="shares-value">{quoting ? localize("Checking…") : quote ? routes.length : '—'}{!l.verified && <small>{localize("Token conversion not verified")}</small>}</span></div> })}
       </> : tab === 'Reference marks' ? <div className="marks-list">
        {displayReference ? <div><div><strong>{referencePriceLabel(displayReference.source)}</strong><span>{localize("USD per underlying share ·")} {age(displayReference.generatedAt)}</span></div><strong>${decimal(displayReference.mid)}</strong></div> : waitingForPrice ? <p className="loading-cue"><LoaderCircle size={13} aria-hidden="true" />{localize("Loading prices…")}</p> : <p>{localize("Reference price")} {priceStatus?.toLowerCase()}.</p>}
        {quote?.chainlink.map(m => { const symbol = asset.listings.find(l => l.listingId === m.listingId)?.symbol; return <div key={m.listingId}><div><strong>{symbol ? `Chainlink · ${symbol}` : 'Chainlink'}</strong><span>{localize("USD per token ·")} {age(m.updatedAt)}</span></div><strong>${decimal(m.price)}</strong></div> })}
       </div> : <div className="rules-list">{!currentDetails ? <p>{localize("Loading issuer details…")}</p> : <><PassportFacts passports={currentDetails.passports} /><div><strong>{localize("Eligibility")}</strong><span>{config?.mode === 'data' ? localize("Trading is unavailable.") : eligibilityMessage(eligibility, eligibilityError, !!config?.routingEnabled, !!wallet)}</span></div></>}</div>}
        {currentDetails && <MarketContext chart={chart} depth={currentDetails.depth} actions={currentDetails.actions} />}
       </div></div></details>}
     </> : <div className="empty-state layer-frame">{localize("No stocks are available.")}</div>}
  </main>
  <ConsoleFooter page={page} mixed={page === '' && references.length > 0} asOf={referenceAsset ? undefined : page === '/compare' ? outside?.result?.observedAt ?? quote?.createdAt ?? board?.asOf : board?.asOf}/>
  {activeId && <Dialog open onOpenChange={open => {
   if (open) return;
   setActiveId('');
   setRecordError('');
   setHashInput('');
   setRecoveryMessage('');
   requestAnimationFrame(() => receiptTriggerRef.current?.focus());
  }} title={currentReceipt ? localize("Trade receipt") : localize("Trade details")} description={currentReceipt ? localize("Amounts and fees for this trade.") : localize("Check the status of your trade.")}>
   {recordError && <p className="field-error" role="alert">{recordError}</p>}
   {recoveryMessage && <p role="status">{recoveryMessage}</p>}
   {recordLoading ? <p role="status">{localize("Checking trade status…")}</p> : config?.mode === 'data' ?
    <div className="ledger-local">
      <p>{localize("Saved on this device. Check your wallet for the current status.")}</p>
      <dl className="quote-details">
        <div><dt>{localize("Trade reference")}</dt><dd>{activeId}</dd></div>
        {activeTracked?.txHash && <div><dt>{localize("Transaction")}</dt><dd>{activeTracked.txHash}</dd></div>}
        {activeTracked?.approvalHash && <div><dt>{localize("Approval")}</dt><dd>{activeTracked.approvalHash}</dd></div>}
      </dl>
    </div> : currentReceipt ?
    <ReceiptDetails receipt={currentReceipt} config={config} assets={assets} verification={verification} allowSuccess={status === 'Trade settled'} /> :
    currentRecord && <>
     {requested && <div className="trade-summary">
      <div className="trade-summary-heading"><AssetLogo ticker={requested.ticker} /><div><h3>{requested.title}</h3><small>{requested.subtitle}</small></div></div>
      <p>{requested.amount}</p>
     </div>}
     <p role="status">{status}{localize(". No receipt is available yet.")}</p>
    </>}
   <div className="receipt-actions">
    {currentReceipt && <Button onClick={() => exportRecord(currentReceipt, currentReceipt.id)}>{localize("Download receipt")}</Button>}
    {config?.mode === 'trade' && status !== 'Trade settled' && <Button variant="outline" disabled={recordLoading} onClick={() => setRefresh(n => n + 1)}>{localize("Refresh status")}</Button>}
   </div>
   {config?.mode === 'trade' && !currentReceipt && !recordLoading && !activeTracked?.pending && currentRecord && <details className="dashboard-disclosure">
    <summary>{localize("Recover an interrupted trade")}</summary>
    {activeTracked?.txHash && <Button variant="outline" size="sm" onClick={() => recover(activeTracked)}>{localize("Report saved hash")}</Button>}
    <p>{localize("Use the original transaction hash from your wallet. Do not send again.")}</p>
    {!activeTracked?.txHash && <><label className="field-label" htmlFor="recovery-hash">{localize("Original transaction hash")}</label><div className="recovery-action-row"><input id="recovery-hash" value={hashInput} onChange={e => setHashInput(e.target.value)} placeholder="0x…" /><Button size="sm" onClick={recoverEntered}>{localize("Save and report")}</Button></div></>}
   </details>}
  </Dialog>}
  {page === '/compare' && config?.mode === 'trade' && wallet && quote && selected && <TradeDialog key={`${quote.quoteId}:${selected.routeId}`} open={buildOpen} onOpenChange={open => { setBuildOpen(open); if (!open && side === 'sell') setBalanceRefresh(n => n + 1) }} config={config} assets={assets} quote={quote} route={selected} wallet={wallet} onWallet={onWallet} onConnect={() => { setBuildOpen(false); setWalletOpen(true) }} onTracked={track} />}
 </div></ReferenceContext.Provider>;
}
