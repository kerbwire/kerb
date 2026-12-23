import { localize } from '../locale';
import { useEffect, useMemo, useRef, useState } from 'react';
import { encodeAbiParameters, getAddress, isAddress, isHash, keccak256, type Hex } from 'viem';
import { customer } from '../customer';
import { verifyReceipt, type ApiConfig, type Asset, type Attestation, type BuildResponse, type BuildStatusResponse, type Quote, type RouteOption, type SignedReceipt, type SubmissionResponse } from '../../../src/client';
import { Button } from '../components/ui/button';
import { Dialog } from '../components/ui/dialog';
import { decimal, rawUnits } from '../live';
import { assertSwapDeadline, ensureSession, getSwapDeadline, isWalletRejection, sendTransaction, signTypedData, SwapDeadlineError, SwapSimulationError, WalletSessionChangedError, type WalletSession } from '../wallet';
import { readTrackedBuilds, resolveTrackedSend, runTrackedSend } from '../storage';
import { matchesReconciledReceipt } from './receiptMatch';
import { TradeReceipt } from './ReceiptDetails';
import { TradeSummary } from './TradeSummary';
import { compactDecimal, issuerName } from './presentation';
import { refreshSelectedQuote, secondsUntilExpiry } from './quoteRefresh';
import { assertApproval, assertPermit, assertSwap, assertTradingConfig, reviewedIntent } from './tradeGuard';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: ApiConfig;
  assets: Asset[] | null;
  quote: Quote;
  route: RouteOption;
  wallet: WalletSession | null;
  onWallet: (wallet: WalletSession | null, expected: WalletSession | null) => void;
  onConnect: () => void;
  onTracked: (buildId: string, txHash?: string, kind?: 'approval' | 'swap') => Promise<void>;
};

type Step = BuildResponse['steps'][number];
const attestationTypes = {
  KerbAttestation: [
    { name: 'wallet', type: 'address' }, { name: 'country', type: 'string' },
    { name: 'notUSPerson', type: 'bool' }, { name: 'notInExcludedJurisdiction', type: 'bool' },
    { name: 'rulesVersion', type: 'string' }, { name: 'issuedAt', type: 'uint256' },
    { name: 'expiresAt', type: 'uint256' }, { name: 'nonce', type: 'string' },
  ]
} as const;
const permitTypes = {
  PermitSingle: [{ name: 'details', type: 'PermitDetails' }, { name: 'spender', type: 'address' }, { name: 'sigDeadline', type: 'uint256' }],
  PermitDetails: [{ name: 'token', type: 'address' }, { name: 'amount', type: 'uint160' }, { name: 'expiration', type: 'uint48' }, { name: 'nonce', type: 'uint48' }],
} as const;
const sameAddress = (a: string, b: string) => isAddress(a) && isAddress(b) && getAddress(a) === getAddress(b);
class TradeGuardError extends Error { }

function guardBeforeSend(check: () => void) {
  try { check(); } catch { throw new TradeGuardError('The build expired or no longer matches the reviewed trade. Obtain a fresh quote and review the new build.'); }
}
const expired = (date: string) => !Number.isFinite(Date.parse(date)) || Date.parse(date) <= Date.now();
const deadlineTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' });
function deadlineLabel(timestamp: string, seconds: number) {
  if (!Number.isFinite(Date.parse(timestamp))) return 'Deadline unavailable';
  return seconds === 0 ? 'Expired' : `Expires in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
}
function permitExpiry(seconds: string | number) {
  const time = Number(seconds) * 1000;
  return Number.isFinite(new Date(time).getTime()) ? deadlineTime.format(time) : 'Unavailable';
}
const swapStatusLabels: Record<string, string> = {
  pending: 'Awaiting confirmation',
  confirmed: 'Confirmed on-chain',
  reverted: 'Failed on-chain. You may still have paid a network fee.',
  replaced: 'Replaced by another transaction. Check your wallet.',
  dropped: 'No longer tracked. Check your wallet.',
  rejected: 'Kerb could not verify this transaction as the reviewed trade. Check your wallet.',
};

function reviewAmount(value: string, unit: string) {
  const short = compactDecimal(value, 8);
  const exact = `${value} ${unit}`;
  return short === value || short === '≈0' ? exact : <span title={exact} aria-label={exact}>{short} {unit}</span>;
}

export function TradeDialog({ open, onOpenChange, config, assets, quote: initialQuote, route: initialRoute, wallet, onWallet, onConnect, onTracked }: Props) {
  const api = customer;
  const [{ quote, route }, setSelection] = useState({ quote: initialQuote, route: initialRoute });
  const [now, setNow] = useState(Date.now);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [affirmed, setAffirmed] = useState(false);
  const [country, setCountry] = useState<string | null>(null);
  const [attestation, setAttestation] = useState<Attestation | null>(null);
  const [build, setBuild] = useState<BuildResponse | null>(null);
  const [buildExpiry, setBuildExpiry] = useState<string | null>(null);
  const [approvalHash, setApprovalHash] = useState<Hex | null>(null);
  const [txHash, setTxHash] = useState<Hex | null>(null);
  const [uncertain, setUncertain] = useState<'approval' | 'swap' | null>(null);
  const [recoveryHash, setRecoveryHash] = useState('');
  const [reported, setReported] = useState(false);
  const [reportResult, setReportResult] = useState<SubmissionResponse | null>(null);
  const [status, setStatus] = useState<BuildStatusResponse | null>(null);
  const [receipt, setReceipt] = useState<SignedReceipt | null>(null);
  const [receiptVerified, setReceiptVerified] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recoveryError, setRecoveryError] = useState('');
  const invalidated = useRef(false);
  const busyRef = useRef<symbol | null>(null);
  const currentWallet = useRef(wallet);
  currentWallet.current = wallet;
  const buildWallet = useRef<string | null>(null);
  const buildRef = useRef<string | null>(null);
  const buildPending = useRef(false);
  const buildQuote = useRef<string | null>(null);
  const refreshController = useRef<AbortController | null>(null);
  const currentContext = useRef({ open, wallet, quoteId: initialQuote.quoteId, routeId: initialRoute.routeId });
  currentContext.current = { open, wallet, quoteId: initialQuote.quoteId, routeId: initialRoute.routeId };

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [open]);

  useEffect(() => () => {
    if (refreshController.current) {
      refreshController.current.abort();
      refreshController.current = null;
      busyRef.current = null;
      setBusy(false);
    }
  }, [open, wallet, initialQuote.quoteId, initialRoute.routeId]);

  useEffect(() => {
    invalidated.current = false;
    if (!buildPending.current) {
      busyRef.current = null;
      setBusy(false);
    }
    setAttestation(null);
    setCountry(null);
    setAffirmed(false);
    setError('');
    if (!wallet) return;
    const invalidate = () => {
      if (currentWallet.current !== wallet) return;
      invalidated.current = true;
      refreshController.current?.abort();
      setAttestation(null);
      setCountry(null);
      setAffirmed(false);
      setError('Wallet account or network changed. Reconnect before continuing; do not repeat an uncertain transaction.');
      onWallet(null, wallet);
    };
    wallet.provider.on('accountsChanged', invalidate);
    wallet.provider.on('chainChanged', invalidate);
    wallet.provider.on('disconnect', invalidate);
    return () => {
      invalidated.current = true;
      wallet.provider.removeListener('accountsChanged', invalidate);
      wallet.provider.removeListener('chainChanged', invalidate);
      wallet.provider.removeListener('disconnect', invalidate);
    };
  }, [wallet, onWallet]);

  useEffect(() => {
    if (!open || !reported || !build) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await api.buildStatus(build.buildId);
        if (stopped) return;
        setStatus(next);
        const sub = next.submissions.find(item => item.txHash.toLowerCase() === txHash?.toLowerCase());
        const terminal = sub && ['confirmed', 'reverted', 'replaced', 'dropped', 'rejected'].includes(sub.status);
        if (next.receipt) {
          const receipt = await api.receipt(next.receipt.id);
          if (stopped) return;
          setReceipt(receipt);
          setReceiptVerified(null);
          const trustedSigner = config.receiptSigner;
          const verified = receipt.body.chainId === config.chainId && receipt.body.buildId === build.buildId && receipt.body.txHash.toLowerCase() === txHash?.toLowerCase() && !!trustedSigner && await verifyReceipt(receipt, trustedSigner);
          if (stopped) return;
          setReceiptVerified(verified);
          if (!verified) setError('Receipt signature could not be verified against the configured signer.');
        }
        if (!terminal || ((sub?.status === 'confirmed' || sub?.status === 'reverted') && !next.receipt)) timer = setTimeout(poll, 5000);
      } catch (err) {
        if (!stopped) { setError(`Status unavailable: ${message(err)}. Tracking will retry.`); timer = setTimeout(poll, 5000); }
      }
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [open, reported, build?.buildId, txHash, config.chainId, config.receiptSigner]);

  async function run(action: () => Promise<void>) {
    if (busyRef.current) return;
    const actionId = Symbol();
    const actionWallet = wallet;
    busyRef.current = actionId;
    setBusy(true); setError('');
    try { await action(); }
    catch (err) {
      if (currentWallet.current !== actionWallet || busyRef.current !== actionId) return;
      if (err instanceof WalletSessionChangedError) {
        invalidated.current = true;
        setAttestation(null); setCountry(null); setAffirmed(false); onWallet(null, actionWallet);
      }
      setError(err instanceof SwapSimulationError ? err.message : isWalletRejection(err) ? 'Wallet request rejected. No new signature or transaction was authorized by this request.' : message(err));
    }
    finally {
      if (busyRef.current === actionId) { busyRef.current = null; setBusy(false); }
    }
  }

  function assertCurrent(session: WalletSession) {
    if (currentWallet.current !== session || (session.isActive && !session.isActive()) || invalidated.current) {
      throw new WalletSessionChangedError('Wallet session changed. Reconnect before continuing.');
    }
  }

  async function checkGate(session: WalletSession) {
    assertTradingConfig(config);
    if (readTrackedBuilds(localStorage).some(item => item.pending)) {
      throw new Error('A wallet request is unresolved. Check Receipts before continuing.');
    }
    if (buildWallet.current && !sameAddress(buildWallet.current, session.address)) throw new Error('Reconnect the wallet that created this build.');
    if (buildQuote.current && buildQuote.current !== `${quote.quoteId}:${route.routeId}`) throw new Error('The selected quote changed. Return to the original build to continue.');
    await ensureSession(session, config);
    assertCurrent(session);
    const [live, eligibility] = await Promise.all([api.config(), api.eligibility(session.address)]);
    assertTradingConfig(live);
    if (live.mode !== 'trade' || !live.routingEnabled || !eligibility.canTrade || live.chainId !== config.chainId || !sameAddress(live.permit2, config.permit2) || !sameAddress(live.router, config.router) || live.fee.bps !== config.fee.bps || (live.fee.recipient?.toLowerCase() ?? null) !== (config.fee.recipient?.toLowerCase() ?? null)) {
      throw new Error('Trading is unavailable for this wallet or region, or the routing configuration changed.');
    }
    if (!eligibility.country) throw new Error('Your region could not be determined.');
    assertCurrent(session);
    return eligibility;
  }

  function requireWallet() {
    if (!wallet) throw new Error('Connect your wallet before continuing.');
    return wallet;
  }
  function requireBuild() {
    if (!build || !attestation) throw new Error('A build and signed declaration are required.');
    if (!buildExpiry || expired(buildExpiry)) throw new Error('Build expired. Request a fresh quote before trading.');
    return { build, attestation };
  }
  async function checkCountry() {
    const eligibility = await checkGate(requireWallet());
    setCountry(eligibility.country);
    setAffirmed(false);
  }

  function acceptBuild(next: BuildResponse) {
    setBuild(next);
    if (next.expiresAt) setBuildExpiry(next.expiresAt);
  }
  function track(id: string, hash?: string, kind?: 'approval' | 'swap') {
    return onTracked(id, hash, kind);
  }

  async function refreshQuote() {
    if (buildRef.current) throw new Error('A build already exists. Continue with its original terms.');
    const controller = new AbortController();
    refreshController.current = controller;
    const context = currentContext.current;
    try {
      const next = await refreshSelectedQuote(api, quote, route, controller.signal);
      const current = currentContext.current;
      if (controller.signal.aborted || refreshController.current !== controller || !current.open || current.wallet !== context.wallet || current.quoteId !== context.quoteId || current.routeId !== context.routeId || (context.wallet && invalidated.current) || buildRef.current) return;
      setSelection(next);
      setRefreshFailed(false);
      setNow(Date.now());
    } catch (err) {
      const current = currentContext.current;
      if (controller.signal.aborted || refreshController.current !== controller || !current.open || current.wallet !== context.wallet || current.quoteId !== context.quoteId || current.routeId !== context.routeId || (context.wallet && invalidated.current)) return;
      setRefreshFailed(true);
      throw err;
    } finally {
      if (refreshController.current === controller) refreshController.current = null;
    }
  }

  async function declare() {
    const session = requireWallet();
    if (!country || !affirmed) throw new Error('Check your country and affirm both statements before signing the declaration.');
    if (!build && (refreshFailed || expired(quote.expiresAt))) throw new Error('Quote expired. Request a fresh quote.');
    const eligibility = await checkGate(session);
    const typed = await api.attestation(session.address);
    assertCurrent(session);
    const m = typed.message;
    if (!sameAddress(m.wallet, session.address) || m.country !== eligibility.country || m.country !== country || !m.notUSPerson || !m.notInExcludedJurisdiction || m.rulesVersion !== eligibility.rulesVersion || typed.domain.name !== 'Kerb' || typed.domain.version !== '1' || typed.domain.chainId !== config.chainId || typed.primaryType !== 'KerbAttestation' || BigInt(m.expiresAt) <= BigInt(Math.floor(Date.now() / 1000))) throw new Error('The declaration does not match the wallet, country or current rules.');
    setCountry(m.country);
    await checkGate(session);
    const signature = await signTypedData(session, config, { domain: typed.domain, types: attestationTypes, primaryType: 'KerbAttestation', message: { ...m, issuedAt: BigInt(m.issuedAt), expiresAt: BigInt(m.expiresAt) } });
    assertCurrent(session);
    setAttestation({ message: m, signature });
  }

  async function createBuild() {
    const session = requireWallet();
    if (!attestation) throw new Error('Sign the region declaration first.');
    if (buildRef.current) throw new Error('A build already exists. Continue tracking it rather than creating another.');
    if (refreshFailed || expired(quote.expiresAt)) throw new Error('Quote expired. Request a fresh quote.');
    buildPending.current = true;
    try {
      await checkGate(session);
      assertCurrent(session);
      if (expired(quote.expiresAt)) throw new Error('Quote expired. Request a fresh quote.');
      const next = await api.build({ quoteId: quote.quoteId, routeId: route.routeId, wallet: session.address, attestation });
      buildRef.current = next.buildId;
      buildWallet.current = session.address;
      buildQuote.current = `${quote.quoteId}:${route.routeId}`;
      acceptBuild(next);
      try {
        await track(next.buildId);
      } catch (err) {
        setRecoveryError(`Build ${next.buildId} was created but could not be saved locally: ${message(err)}. Record this build ID for recovery.`);
      }
    } finally {
      buildPending.current = false;
    }
  }

  async function approve(step: Extract<Step, { kind: 'approve' }>) {
    const session = requireWallet(); const current = requireBuild();
    if (approvalHash || uncertain) throw new Error('An approval may already be pending. Check its status before proceeding.');
    await checkGate(session);
    requireBuild();
    const tx = step.tx;
    guardBeforeSend(() => assertApproval(step, reviewedIntent(config, quote, route, session.address, Math.floor(Date.now() / 1000))));
    await track(current.build.buildId);
    let hash: Hex;
    try {
      hash = await runTrackedSend(localStorage, navigator.locks, current.build.buildId, 'approval', async () => {
        await track(current.build.buildId);
        guardBeforeSend(() => {
          requireBuild();
          assertApproval(step, reviewedIntent(config, quote, route, session.address, Math.floor(Date.now() / 1000)));
        });
        const result = await sendTransaction(session, config, tx);
        if (!isHash(result)) throw new Error('Wallet returned an invalid approval hash.');
        return result;
      }, err => err instanceof TradeGuardError || err instanceof WalletSessionChangedError || isWalletRejection(err));
    } catch (err) {
      try {
        if (readTrackedBuilds(localStorage).some(item => item.id === current.build.buildId && item.pending === 'approval')) { setUncertain('approval'); setRecoveryError(message(err)); }
        await track(current.build.buildId);
      } catch (storageError) {
        const detail = `${message(err)}. Recovery storage unavailable: ${message(storageError)}.`;
        setUncertain('approval'); setRecoveryError(detail); throw new Error(detail);
      }
      throw err;
    }
    setApprovalHash(hash);
    try { await track(current.build.buildId, hash, 'approval'); }
    catch (err) {
      const detail = `Approval ${hash} was sent, but could not be saved locally: ${message(err)}. Record this hash and check its status.`;
      setRecoveryError(detail); throw new Error(detail);
    }
  }

  async function checkApproval() {
    const session = requireWallet(); const current = requireBuild();
    if (!approvalHash) throw new Error('No approval hash is available. Check your wallet before trying again.');
    await ensureSession(session, config);
    const receipt = await session.provider.request({ method: 'eth_getTransactionReceipt', params: [approvalHash] });
    if (!receipt) throw new Error('Approval is pending. Check again after it confirms.');
    if (receipt.status !== '0x1') throw new Error('Approval reverted. Check your wallet; no swap was sent.');
    await checkGate(session);
    const next = await api.refresh(current.build.buildId, current.attestation);
    if (next.steps.some(item => item.kind === 'approve')) throw new Error('The approval is confirmed, but the required allowance is not yet available. Check again.');
    acceptBuild(next); setApprovalHash(null); setUncertain(null); setRecoveryError('');
  }

  async function permit(step: Extract<Step, { kind: 'permit' }>) {
    const session = requireWallet(); const current = requireBuild();
    await checkGate(session);
    requireBuild();
    const typed = step.typedData; const p = typed.message;
    await track(current.build.buildId);
    requireBuild();
    guardBeforeSend(() => assertPermit(step, reviewedIntent(config, quote, route, session.address, Math.floor(Date.now() / 1000))));
    const signature = await signTypedData(session, config, { domain: typed.domain, types: permitTypes, primaryType: 'PermitSingle', message: { ...p, details: { ...p.details, amount: BigInt(p.details.amount) }, sigDeadline: BigInt(p.sigDeadline) } });
    assertCurrent(session);
    await checkGate(session);
    acceptBuild(await api.finalize(current.build.buildId, signature, current.attestation));
  }

  async function sendSwap(step: Extract<Step, { kind: 'swap' }>) {
    const session = requireWallet(); const current = requireBuild();
    if (txHash || uncertain) throw new Error('A swap may already have been sent. Recover the original transaction instead of sending again.');
    await checkGate(session);
    requireBuild();
    const tx = step.tx;
    const expectedHash = keccak256(encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'address' }, { type: 'address' }, { type: 'uint256' }, { type: 'bytes' }],
      [BigInt(tx.chainId), tx.from, tx.to, BigInt(tx.value), tx.data],
    ));
    if (tx.chainId !== config.chainId || !sameAddress(tx.from, session.address) || !sameAddress(tx.to, config.router) || tx.value !== '0' || expectedHash.toLowerCase() !== step.payloadHash.toLowerCase()) throw new Error('Final transaction does not match the connected wallet, configured router or validated payload hash.');
    assertSwapDeadline(tx.data);
    guardBeforeSend(() => assertSwap(step, reviewedIntent(config, quote, route, session.address, Math.floor(Date.now() / 1000))));
    await track(current.build.buildId);
    let hash: Hex;
    try {
      hash = await runTrackedSend(localStorage, navigator.locks, current.build.buildId, 'swap', async () => {
        await track(current.build.buildId);
        guardBeforeSend(() => {
          requireBuild();
          assertSwap(step, reviewedIntent(config, quote, route, session.address, Math.floor(Date.now() / 1000)));
        });
        const result = await sendTransaction(session, config, step.tx);
        if (!isHash(result)) throw new Error('Wallet returned an invalid transaction hash.');
        return result;
      }, err => err instanceof TradeGuardError || err instanceof SwapDeadlineError || err instanceof SwapSimulationError || err instanceof WalletSessionChangedError || isWalletRejection(err));
    } catch (err) {
      try {
        if (readTrackedBuilds(localStorage).some(item => item.id === current.build.buildId && item.pending === 'swap')) { setUncertain('swap'); setRecoveryError(message(err)); }
        await track(current.build.buildId);
      } catch (storageError) {
        const detail = `${message(err)}. Recovery storage unavailable: ${message(storageError)}.`;
        setUncertain('swap'); setRecoveryError(detail); throw new Error(detail);
      }
      throw err;
    }
    setTxHash(hash);
    try { await track(current.build.buildId, hash); }
    catch (err) {
      const detail = `Transaction ${hash} was sent, but could not be saved locally: ${message(err)}. Record this hash and do not send again.`;
      setUncertain('swap'); setRecoveryError(detail); throw new Error(detail);
    }
    try { setReportResult(await api.report(current.build.buildId, hash, current.attestation)); setReported(true); }
    catch (err) {
      try {
        if (await recoverReported(current.build.buildId, hash)) return;
      } catch (statusError) {
        throw new Error(`Transaction ${hash} was sent; reporting failed: ${message(err)}. Status lookup also failed: ${message(statusError)}. Retry the original hash; do not send again.`);
      }
      throw new Error(`Transaction ${hash} was sent, but reporting failed: ${message(err)}. Retry reporting the same hash; do not send again.`);
    }
  }

  async function recoverReported(buildId: string, hash: Hex) {
    const current = await api.buildStatus(buildId);
    if (!current.submissions.some(item => item.txHash.toLowerCase() === hash.toLowerCase())) return false;
    setStatus(current);
    setReported(true);
    return true;
  }

  async function reportHash(hash: Hex) {
    if (!build) throw new Error('No build is available for this transaction.');
    let storageError = '';
    try { await track(build.buildId, hash); } catch (err) { storageError = message(err); }
    try {
      setReportResult(await api.report(build.buildId, hash));
    } catch (err) {
      try {
        if (!await recoverReported(build.buildId, hash)) throw err;
      } catch (statusError) {
        if (statusError === err) throw err;
        throw new Error(`Reporting failed: ${message(err)}. Status lookup also failed: ${message(statusError)}. Keep the original hash and do not send again.`);
      }
    }
    setReported(true);
    if (storageError) throw new Error(`Transaction reported, but the hash could not be saved locally: ${storageError}. Record ${hash} for recovery.`);
    setRecoveryError('');
  }

  async function recoverHash() {
    if (!isHash(recoveryHash)) throw new Error('Enter the original transaction hash from your wallet.');
    if (!build) throw new Error('No build is available for this transaction.');
    if (!uncertain) throw new Error('There is no unresolved wallet request.');
    await resolveTrackedSend(localStorage, navigator.locks, build.buildId, recoveryHash, uncertain);
    if (uncertain === 'approval') {
      if (!build) throw new Error('No build is available for this approval.');
      setApprovalHash(recoveryHash);
      await track(build.buildId, recoveryHash, 'approval');
      setRecoveryError('');
      return;
    }
    setTxHash(recoveryHash);
    setUncertain(null);
    setRecoveryError('');
    await reportHash(recoveryHash);
  }

  const step = build?.steps[0];
  const swapData = step?.kind === 'swap' ? step.tx.data : null;
  const swapExpiry = useMemo(() => {
    if (!swapData) return null;
    try {
      const deadline = getSwapDeadline(swapData);
      if (deadline === undefined) return null;
      const date = new Date(Number(deadline) * 1000);
      return Number.isFinite(date.getTime()) ? date.toISOString() : null;
    } catch {
      return null;
    }
  }, [swapData]);
  const submission = status?.submissions.find(item => item.txHash.toLowerCase() === txHash?.toLowerCase());
  const unavailable = refreshFailed || config.mode !== 'trade' || !config.routingEnabled;
  const quoteSeconds = refreshFailed ? 0 : secondsUntilExpiry(quote.expiresAt, now);
  const buildSeconds = buildExpiry ? secondsUntilExpiry(buildExpiry, now) : 0;
  const swapSeconds = swapExpiry ? secondsUntilExpiry(swapExpiry, now) : 0;
  const payment = config.paymentToken;
  const buy = quote.side === 'buy';
  const spent = rawUnits(route.totalInRaw, buy ? payment.decimals : route.decimals);
  const inputUnit = buy ? payment.symbol : `${route.symbol} tokens`;
  const spendingAmount = `${spent} ${inputUnit}`;
  const outputUnit = buy ? `${route.symbol} tokens` : payment.symbol;
  const estimate = buy ? rawUnits(route.expectedOutRaw, route.decimals) : route.expectedNetUsd === null ? null : decimal(route.expectedNetUsd);
  const minimum = rawUnits(route.minOutRaw, buy ? route.decimals : payment.decimals);
  const recipient = build ? buildWallet.current : wallet?.address;
  const tracking = submission ?? reportResult;
  const trackingPaused = tracking?.detail?.startsWith('automatic tracking paused;');
  const settlementMismatch = submission?.reconciliation?.ok === false || tracking?.detail?.startsWith('settled with discrepancy');
  const trackingLabel = tracking ? (Object.hasOwn(swapStatusLabels, tracking.status) ? swapStatusLabels[tracking.status] : 'Status unavailable') : 'Sent; not yet reported to Kerb';
  const readyToReviewSwap = wallet && build && !txHash && !uncertain && !approvalHash && step?.kind === 'swap';
  const receiptBody = receipt?.body;
  const presentReceipt = receiptVerified === true && tracking?.status === 'confirmed' && !settlementMismatch && !trackingPaused && !uncertain
    && !!status && !!receipt && !!txHash && matchesReconciledReceipt(status, receipt, txHash)
    && receiptBody?.status === 'settled' && receiptBody.chainId === config.chainId && receiptBody.buildId === build?.buildId && receiptBody.txHash.toLowerCase() === txHash?.toLowerCase()
    && receiptBody.quoteId === quote.quoteId && receiptBody.routeId === route.routeId && receiptBody.side === quote.side && receiptBody.listing.id === route.listingId
    && receiptBody.quoted.totalIn === route.totalInRaw && receiptBody.quoted.minOut === route.minOutRaw
    && !!recipient && sameAddress(receiptBody.wallet, recipient)
    && sameAddress(receiptBody.tokenIn, route.tokenIn) && sameAddress(receiptBody.tokenOut, route.tokenOut);
  const reviewBody = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (presentReceipt && reviewBody.current) reviewBody.current.scrollTop = 0;
  }, [presentReceipt]);

  const signedReceipt = <TradeReceipt receipt={receipt} buildId={build?.buildId} txHash={txHash} config={config} assets={assets} verified={receiptVerified} allowSuccess={presentReceipt} />;
  const tradeReview = <>
    <TradeSummary
      ticker={quote.ticker} title={quote.name} subtitle={`${issuerName(route.issuer)} · ${config.chainName}`}
      received={estimate === null ? 'Unavailable' : reviewAmount(estimate, outputUnit)}
      paid={reviewAmount(spent, inputUnit)} shares={route.expectedShares}
    />
    <dl className="quote-details">
      <div><dt>Minimum to receive</dt><dd>{reviewAmount(minimum, outputUnit)}</dd></div>
      {recipient && <div><dt>Recipient wallet</dt><dd>{recipient.slice(0, 6)}…{recipient.slice(-4)}</dd></div>}
      <div><dt>{buy ? localize("Kerb fee") : 'Est. Kerb fee'}</dt><dd>{rawUnits(route.kerbFee.raw, payment.decimals)} {payment.symbol} ({route.kerbFee.bps / 100}%)<small>{buy ? 'Included in what you pay' : 'Deducted from what you receive'}</small></dd></div>
      <div><dt>Est. network fee</dt><dd>{route.gas.usd === null ? `${decimal(route.gas.eth)} ETH` : `$${decimal(route.gas.usd)}`}<small>Check the final fee in your wallet</small></dd></div>
      {!build && <div><dt>Quote deadline</dt><dd>{deadlineLabel(quote.expiresAt, quoteSeconds)}</dd></div>}
      {build && !txHash && <div><dt>Preparation deadline</dt><dd>{buildExpiry ? deadlineLabel(buildExpiry, buildSeconds) : 'Deadline unavailable; cannot continue'}</dd></div>}
      {step?.kind === 'swap' && !txHash && <div><dt>Swap deadline</dt><dd>{swapExpiry ? deadlineLabel(swapExpiry, swapSeconds) : 'Deadline unavailable or invalid; cannot send'}</dd></div>}
      {build && !txHash && <div><dt>Wallet simulation</dt><dd>{build.recipientStatus === 'simulation_passed' ? 'Passed. Conditions can still change.' : 'The swap has not passed simulation for this wallet.'}</dd></div>}
      {step?.kind === 'permit' && <div><dt>Spending authorization</dt><dd>Sign by {permitExpiry(step.typedData.message.sigDeadline)}.<small>Permission ends {permitExpiry(step.typedData.message.details.expiration)}.</small></dd></div>}
      {approvalHash && <div><dt>Spending approval</dt><dd>Sent. Wait for confirmation before continuing.</dd></div>}
      {txHash && <div><dt>Swap status</dt><dd>{settlementMismatch ? 'Confirmed on-chain, but the recorded amounts or fee do not match the signed terms.' : trackingPaused ? 'Automatic tracking paused. The trade has not been confirmed.' : trackingLabel}</dd></div>}
    </dl>
  </>;
  return <Dialog open={open} onOpenChange={next => {
    if (!next && buildPending.current) {
      setError('Build creation is in progress. Wait for the result before closing this dialog.');
      return;
    }
    onOpenChange(next);
  }} title={`${buy ? 'Buy' : 'Sell'} ${route.symbol}`} description={presentReceipt ? 'Amounts and fees from your signed receipt.' : 'Approve in your wallet. Sending a swap does not confirm the trade.'}>
    <div className="trade-review-body" role="region" aria-label={localize("Trade details")} tabIndex={0} ref={reviewBody}>
      {presentReceipt ? signedReceipt : !build && !quoteSeconds
        ? <p role="status">{issuerName(route.issuer)} · {route.symbol}. Refresh to review current amounts.</p>
        : tradeReview}
      {uncertain && <p className="field-error">The wallet or network response was uncertain. Check your wallet and the original transaction before taking further action. Do not send again.</p>}
      {txHash && !uncertain && tracking?.status !== 'confirmed' && tracking?.status !== 'reverted' && <p role="status">Check the original transaction in your wallet. Do not send again.</p>}
      {!presentReceipt && (build || quoteSeconds > 0) && <details>
        <summary>Exact amounts and trade details</summary>
        <dl className="quote-details">
          <div><dt>You pay</dt><dd>{spendingAmount}</dd></div>
          {!buy && <div><dt>Requested shares</dt><dd>{decimal(quote.amount)} {quote.ticker} {localize("shares")}</dd></div>}
          <div><dt>Estimated to receive</dt><dd>{estimate === null ? localize("Unavailable") : `${estimate} ${outputUnit}`}</dd></div>
          <div><dt>{localize("Share equivalent")}</dt><dd>{decimal(route.expectedShares)} {quote.ticker} {localize("shares")}</dd></div>
          <div><dt>Minimum to receive</dt><dd>{minimum} {outputUnit}</dd></div>
          {buy && <div><dt>Minimum equivalent</dt><dd>{decimal(route.minShares)} {quote.ticker} {localize("shares")}</dd></div>}
          <div><dt>Estimated swap network fee</dt><dd>{decimal(route.gas.eth)} ETH</dd></div>
          <div><dt>{localize("Route")}</dt><dd>{route.routeLabel}</dd></div>
          <div><dt>Slippage tolerance</dt><dd>{quote.slippageBps / 100}%</dd></div>
          <div><dt>Quote deadline</dt><dd>{Number.isFinite(Date.parse(quote.expiresAt)) ? deadlineTime.format(new Date(quote.expiresAt)) : localize("Unavailable")}</dd></div>
          {buildExpiry && <div><dt>Preparation deadline</dt><dd>{Number.isFinite(Date.parse(buildExpiry)) ? deadlineTime.format(new Date(buildExpiry)) : localize("Unavailable")}</dd></div>}
          {swapExpiry && <div><dt>Swap deadline</dt><dd>{deadlineTime.format(new Date(swapExpiry))}</dd></div>}
        </dl>
        <details className="dashboard-disclosure">
          <summary>Wallet and transaction details</summary>
          <dl className="quote-details">
            {country && <div><dt>Detected country</dt><dd>{country}</dd></div>}
            <div><dt>Chain ID</dt><dd>{config.chainId}</dd></div>
            {recipient && <div><dt>Recipient address</dt><dd>{recipient}</dd></div>}
            <div><dt>Input token address</dt><dd>{route.tokenIn}</dd></div>
            <div><dt>Output token address</dt><dd>{route.tokenOut}</dd></div>
            <div><dt>Permit2 address</dt><dd>{config.permit2}</dd></div>
            <div><dt>Router address</dt><dd>{config.router}</dd></div>
            <div><dt>{localize("Shares per token")}</dt><dd>{route.sharesPerToken} (server-provided conversion)</dd></div>
            <div><dt>Kerb fee details</dt><dd>{route.kerbFee.bps} bps · {route.kerbFee.raw} raw units · recipient {route.kerbFee.recipient ?? 'none'}</dd></div>
            <div><dt>Quote ID</dt><dd>{quote.quoteId}</dd></div>
            <div><dt>Route ID</dt><dd>{route.routeId}</dd></div>
            {build && <div><dt>Build ID</dt><dd>{build.buildId}</dd></div>}
            {approvalHash && <div><dt>Approval transaction hash</dt><dd>{approvalHash}</dd></div>}
            {txHash && <div><dt>Swap transaction hash</dt><dd>{txHash}</dd></div>}
            {tracking && <div><dt>Report status</dt><dd>{tracking.status}{tracking.detail ? `: ${tracking.detail}` : ''}</dd></div>}
            {readyToReviewSwap && <>
              <div><dt>Transaction target</dt><dd>{step.tx.to}</dd></div>
              <div><dt>Transaction value</dt><dd>{step.tx.value}</dd></div>
              <div><dt>Payload hash</dt><dd>{step.payloadHash}</dd></div>
              <div><dt>Calldata</dt><dd>{step.tx.data}</dd></div>
              <div><dt>Gas limit</dt><dd>{step.tx.gas ?? 'Wallet estimate'}</dd></div>
            </>}
          </dl>
        </details>
      </details>}
      {!presentReceipt && signedReceipt}
    </div>
    <div className="trade-review-actions">
      <p role="status">{!build && !quoteSeconds ? 'Quote expired. Refresh the quote before building.' : ''}</p>
      {buildPending.current && <p role="status">Creating and saving the build. Wait for the result before closing this dialog.</p>}
      {unavailable && !refreshFailed && <p className="field-error">Routing is disabled or this service is data-only. No signing is available.</p>}
      {recoveryError && recoveryError !== error && <p role="alert" className="field-error">{recoveryError}</p>}
      <p role="alert" className="field-error">{error}</p>
      {uncertain && !approvalHash && !txHash && <>
        <label htmlFor="recovery-hash">{localize("Original")} {uncertain} transaction hash from your wallet</label>
        <input id="recovery-hash" value={recoveryHash} onChange={event => setRecoveryHash(event.target.value)} autoComplete="off" />
        <Button className="full-width" disabled={busy} onClick={() => void run(recoverHash)}>Recover original transaction</Button>
      </>}
      {!wallet && <Button className="full-width" disabled={busy || unavailable} onClick={onConnect}>Connect wallet</Button>}
      {wallet && !attestation && !country && <Button className="full-width" disabled={busy || unavailable} onClick={() => void run(checkCountry)}>Check eligibility and country</Button>}
      {wallet && !attestation && country && <>
        <label><input type="checkbox" checked={affirmed} onChange={event => setAffirmed(event.target.checked)} /> I affirm that my country is {country}, I am not a US person, and I am not in an excluded jurisdiction. The declaration includes my wallet and country.</label>
        <Button className="full-width" disabled={busy || unavailable || !affirmed || (!build && !quoteSeconds)} onClick={() => void run(declare)}>Sign region declaration</Button>
      </>}
      {wallet && attestation && !build && <Button className="full-width" disabled={busy || unavailable || !quoteSeconds} onClick={() => void run(createBuild)}>Prepare trade</Button>}
      {wallet && build && !txHash && !uncertain && step?.kind === 'approve' && !approvalHash && <>
        <p className="trade-review-note">Allow Permit2 to spend up to <strong>{spendingAmount}</strong>. This approval has its own network fee; check it in your wallet. Approval does not send the swap.</p>
        <Button className="full-width" disabled={busy || unavailable} onClick={() => void run(() => approve(step))}>Approve exact amount in wallet</Button>
      </>}
      {wallet && approvalHash && !txHash && <Button className="full-width" disabled={busy || unavailable} onClick={() => void run(checkApproval)}>Check approval status</Button>}
      {wallet && build && !txHash && !uncertain && !approvalHash && step?.kind === 'permit' && <>
        <p className="trade-review-note">Allow the swap router to spend up to <strong>{spendingAmount}</strong>. Signing does not send the swap.</p>
        <Button className="full-width" disabled={busy || unavailable} onClick={() => void run(() => permit(step))}>Sign spending authorization</Button>
      </>}
      {readyToReviewSwap && <Button className="full-width" disabled={busy || unavailable || !swapSeconds} onClick={() => void run(() => sendSwap(step))}>Send swap in wallet</Button>}
      {txHash && !reported && <Button className="full-width" disabled={busy} onClick={() => void run(() => reportHash(txHash))}>Retry reporting original hash</Button>}
      {!build && <Button className="full-width" variant="ghost" disabled={busy} onClick={() => void run(refreshQuote)}>{busy && refreshController.current ? localize("Refreshing quote…") : localize("Refresh quote")}</Button>}
    </div>
  </Dialog>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
