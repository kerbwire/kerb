import { useEffect, useRef, useState } from 'react';
import { Menu, X, BookOpen } from 'lucide-react';
import { Button } from './ui/button';
import { SocialLinks } from './SocialLinks';
import { ContractAddress } from './ContractAddress';
import type { ApiConfig } from '../../../src/client';
import { accessMode, tradingLink } from './accessMode';
type ModeProps = { config?: ApiConfig | null };
export function Brand() { return <a href="/" className="brand" aria-label="KERB AGENTS home"><img src="/media/mascot.png" alt="" />KERB <span>AGENTS</span></a> }
export function Navbar({ config }: ModeProps = {}) {
 const routed = accessMode(config) === 'routed';
 const [open, setOpen] = useState(false); const [scrolled, setScrolled] = useState(false); const toggleRef = useRef<HTMLButtonElement>(null);
 useEffect(() => { const f = () => setScrolled(scrollY > 40); f(); window.addEventListener('scroll', f, { passive: true }); return () => window.removeEventListener('scroll', f) }, []);
 useEffect(() => { if (!open) return; const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); toggleRef.current?.focus() } }; const media = window.matchMedia('(min-width: 1001px)'); const onResize = () => { if (media.matches) setOpen(false) }; document.addEventListener('keydown', onKeyDown); media.addEventListener('change', onResize); return () => { document.removeEventListener('keydown', onKeyDown); media.removeEventListener('change', onResize) } }, [open]);
 return <nav className={`navbar ${scrolled ? 'scrolled' : ''}`} aria-label="Main navigation"><Brand /><div className="desktop-nav"><a href="/#home">Home</a><a href="/dashboard/baskets">Baskets</a><a href="/dashboard/after-hours">24/7 Tape</a><a href="/agents">Agents</a>{config?.kerbAi && <a href="/dashboard?ai=1">Kerb AI</a>}</div><div className="nav-actions"><ContractAddress config={config} placement="landing" /><SocialLinks placement="header" /><a href="/docs" className="circle liquid-glass" aria-label="Read documentation"><BookOpen size={15} /></a><Button variant="outline" size="sm" asChild><a href={routed ? '/dashboard/compare' : '/dashboard'}>{routed ? 'Check access' : 'Open console'}</a></Button><button ref={toggleRef} className="menu-toggle circle" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="mobile-navigation" aria-label={open ? 'Close menu' : 'Open menu'}>{open ? <X size={18} /> : <Menu size={18} />}</button></div><div id="mobile-navigation" className="mobile-nav" hidden={!open}><a href="/#home" onClick={() => setOpen(false)}>Home</a><a href="/dashboard/baskets" onClick={() => setOpen(false)}>Stock Baskets</a><a href="/dashboard/after-hours" onClick={() => setOpen(false)}>24/7 Tape</a><a href="/agents" onClick={() => setOpen(false)}>AI Agents (MCP)</a>{config?.kerbAi && <a href="/dashboard?ai=1" onClick={() => setOpen(false)}>Kerb AI</a>}<a href="/docs" onClick={() => setOpen(false)}>Documentation</a><ContractAddress config={config} placement="menu" /><SocialLinks placement="menu" onNavigate={() => setOpen(false)} /></div></nav>
}
export function TradingAccessLink({ config }: ModeProps) {
 const href = tradingLink(config, typeof window === 'undefined' ? '' : window.location.origin);
 if (!href) return null;
 const external = href.startsWith('https://');
 return <a className="kerb-access-link" href={href} referrerPolicy="no-referrer" rel="noreferrer">
  Check trading access{external && <span aria-hidden="true"> ↗</span>}
 </a>;
}
export function Footer({ config }: ModeProps = {}) {
 const mode = accessMode(config);
 const label = { data: 'Public dashboard · View only', routed: 'Robinhood Chain · Eligibility required', closed: 'Public trading unavailable', unknown: 'Trading status unavailable' }[mode];
 return <footer><div className="footer-top"><Brand /><p>Compare issuers. One ticker at a time.</p><SocialLinks placement="footer" /><a href="/#home" className="back-top">Back to top</a></div><p className="issuer-note">Kerb is independent of Robinhood Markets, Inc. No affiliation or endorsement is implied.</p><div className="footer-bottom"><span>© {new Date().getFullYear()} KERB AGENTS</span><div><a href="/dashboard/baskets">Baskets</a><a href="/dashboard/after-hours">24/7 Tape</a><a href="/agents">Agents</a><a href="/docs">Documentation</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a>{mode === 'data' && <a href="/docs#verify">Verify release</a>}<a href="/docs#contact">Help</a></div><span>{label}</span></div></footer> }
export function LayerIcon({ type, className = '' }: { type: 'resolve' | 'price' | 'rules', className?: string }) { return <div className={`layer-icon ${type} ${className}`} aria-hidden="true"><div className="orbit orbit-a" /><div className="orbit orbit-b" /><div className="orbit orbit-c" />{type === 'resolve' ? <><span className="icon-tile">A</span><span className="icon-tile second">A</span><span className="icon-tile third">A</span></> : type === 'price' ? <><div className="measure-bar" /><div className="measure-bar second" /><div className="measure-bar third" /></> : <div className="icon-gate"><span>✓</span></div>}</div> }
