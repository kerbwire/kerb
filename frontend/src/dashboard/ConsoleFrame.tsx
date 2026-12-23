import { lazy, Suspense, type ReactNode } from 'react';
import { ArrowRightLeft, BookOpen, Clock3, Info, Layers, LayoutGrid, LockKeyhole, MoonStar, ReceiptText, Star, Terminal } from 'lucide-react';
import { Brand, TradingAccessLink } from '../components/shared';
import { ContractAddress } from '../components/ContractAddress';
import { SocialLinks } from '../components/SocialLinks';
import { tradingLink } from '../components/accessMode';
import type { ApiConfig } from '../../../src/client';

const Assistant = lazy(() => import('../ai/Assistant'));

const pages = [
  ['', 'Overview', LayoutGrid, 'How quotes work', 'price'],
  ['/compare', 'Compare', ArrowRightLeft, 'Read the rules', 'rules'],
  ['/baskets', 'Baskets', Layers, 'How baskets route', 'price'],
  ['/after-hours', '24/7 Tape', MoonStar, 'Market data', 'market'],
  ['/watchlist', 'Watchlist', Star, 'How we calculate prices', 'price'],
  ['/receipts', 'Receipts', ReceiptText, 'About receipts', 'contact'],
] as const;

export function ConsoleHeader({ page, config, children }: {
  page: string; config: ApiConfig | null; children: ReactNode;
}) {
  const hasTokenCa = !!config?.tokenCa?.trim();
  const hasAccessLink = config?.mode === 'data' && !!tradingLink(config, typeof window === 'undefined' ? '' : window.location.origin);
  return <><header className="desk-header">
    {config?.kerbAi ? <div className="kai-brand"><Brand />
      <Suspense fallback={null}><Assistant /></Suspense>
    </div> : <Brand />}
    <nav aria-label="Console navigation" className="desk-nav">
      {pages.map(([path, title, Icon]) =>
        <a key={path} href={'/dashboard' + path} aria-current={page === path ? 'page' : undefined}>
          <span><Icon aria-hidden="true" size={17} /></span>{title}
        </a>)}
    </nav>
    <div className="desk-actions">
      <a href="/agents" aria-label="AI Agents MCP Hub"><Terminal size={18} /><span>Agents</span></a>
      <a href="/docs" aria-label="Documentation"><BookOpen size={18} /><span>Docs</span></a>
      {config?.mode === 'trade' ? children :
        <span className="desk-mode" title="Market information only. Trading is unavailable.">
          <LockKeyhole size={15} /> {config ? 'View only' : 'Connecting…'}
        </span>}
    </div>
  </header>
  {(hasTokenCa || hasAccessLink) && (
    <div className="desk-utility-bar">
      <ContractAddress config={config} placement="console" />
      {config?.mode === 'data' && <TradingAccessLink config={config} />}
    </div>
  )}</>;
}

const date = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit' });
export function ConsoleFooter({ page, asOf, mixed }: { page: string; asOf?: string; mixed?: boolean }) {
  const [, , , title, hash] = pages.find(([path]) => path === page) ?? pages[0];
  const time = asOf ? Date.parse(asOf) : NaN;
  return <><div className="desk-foot">
    {page === '/receipts' ? <span><Info size={16} />Only trades saved on this device appear here</span> :
      <span>{Number.isFinite(time) && <>
        <Clock3 size={16} /> {mixed ? 'Issuer snapshot' : 'Snapshot'}
        <time dateTime={asOf}>{date.format(time)} · {clock.format(time)} UTC</time>
      </>}</span>}
    <a href={'/docs#' + hash}>{title}</a>
  </div>
  <SocialLinks placement="console" />
  <p className="issuer-note">Kerb is independent of Robinhood Markets, Inc. No affiliation or endorsement is implied.</p></>;
}
