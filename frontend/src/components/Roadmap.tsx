import { localize } from '../locale';
import { useContext, useEffect, useRef, useState } from 'react';
import { motion, useInView, useReducedMotion } from 'framer-motion';
import { Check, Fingerprint, Layers, ShieldCheck, Route, Terminal, Receipt } from 'lucide-react';
import { MotionContext, Reveal } from './motion';

const stages = [
 { id: 'catalog', label: 'Map the issuers', title: 'Start with the real contract.', description: 'Connect each ticker to its issuer listings, chains and verified contracts. Fake tokens and unsupported pools stay outside the route catalog.', checks: ['Canonical contract checks', 'Issuer and ticker mapping', 'Verified pool allowlist'], icon: Fingerprint, link: 'resolve' },
 { id: 'prices', label: 'Normalize prices', title: 'Make the units match.', description: 'Convert token prices to underlying units, account for corporate actions and attach reference marks with market-session and freshness data.', checks: ['Shares per token', 'Corporate actions', 'Quotes ranked after fees'], icon: Layers, link: 'price' },
 { id: 'eligibility', label: 'Check eligibility', title: 'Know when to stop.', description: 'Apply token controls and regional rules at quote and build time. Missing attestations and unverified scope return an explicit refusal.', checks: ['Default-deny write requests', 'Paused and frozen-token checks', 'Legal scope gate'], icon: ShieldCheck, link: 'rules' },
 { id: 'routes', label: 'Build the route', title: 'Simulate before a signature.', description: 'Prepare same-chain swaps, starting with Robinhood Chain. Verify the recipient, fee and minimum output before returning an unsigned transaction to the wallet.', checks: ['Swap simulation', 'Recipient matches signer', 'Issuer contract verification'], icon: Route, link: 'route' },
 { id: 'agents', label: 'Connect the agents', title: 'One core for apps and agents.', description: 'Expose the same pricing, eligibility and build rules through REST, SDK and MCP. Add metered data access and streams while signing stays on your host.', checks: ['API and MCP compatibility', 'Duplicate payment protection', 'Stream access and rate limits'], icon: Terminal, link: 'agents' },
 { id: 'receipts', label: 'Verify the record', title: 'Receipts you can check.', description: 'Sign route, refusal and payment records, and anchor hourly receipt roots on Robinhood Chain. Complete security and operational checks before public routing.', checks: ['Receipt and anchor verification', 'Fee reconciliation and alerts', 'Written launch sign-off'], icon: Receipt, link: 'route' },
];
const positions = [[20, 15], [80, 15], [80, 50], [20, 50], [20, 85], [80, 85]];
const path = 'M200 90 H800 C1020 90 1020 300 800 300 H200 C-20 300 -20 510 200 510 H800';
export function Roadmap({ note = 'Live comparisons are available now. Public trading is disabled on this dashboard.' }: { note?: string } = {}) {
 const [selected, setSelected] = useState(0), [visible, setVisible] = useState(!document.hidden);
 const ref = useRef<HTMLDivElement>(null), inView = useInView(ref, { margin: '100px' });
 const paused = useContext(MotionContext), reduced = useReducedMotion();
 useEffect(() => { const update = () => setVisible(!document.hidden); document.addEventListener('visibilitychange', update); return () => document.removeEventListener('visibilitychange', update) }, []);
 const stage = stages[selected], Icon = stage.icon;
 const select = (index: number, focus = false) => { setSelected(index); if (focus) document.getElementById(`roadmap-stop-${index}`)?.focus() };
 return <section className="section roadmap-section snake-section" id="roadmap">
  <Reveal><span className="eyebrow">{localize("THE ROADMAP")}</span><div className="roadmap-heading"><h2>{localize("From verified data")}<br />{localize("to")} <em>{localize("your signature.")}</em></h2><p>{localize("Follow the planned milestones.")}<br />{localize("Choose a stop to explore what comes next.")}</p></div></Reveal>
  <div className="snake-layout" ref={ref}>
   <div className="snake-canvas" role="tablist" aria-label={localize("Planned roadmap milestones")} data-paused={paused || reduced || !inView || !visible}>
    <img className="snake-art snake-art-top" src="/media/border-corner-v2.png" alt="" loading="lazy" />
    <img className="snake-art snake-art-bottom" src="/media/border-corner-v2.png" alt="" loading="lazy" />
    <svg viewBox="0 0 1000 600" preserveAspectRatio="none" aria-hidden="true">
     <defs><linearGradient id="road-color" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#eee5d5" /><stop offset=".5" stopColor="#9bc8b9" /><stop offset="1" stopColor="#ede8de" /></linearGradient><filter id="road-glow" x="-30%" y="-40%" width="160%" height="180%"><feGaussianBlur stdDeviation="7" /></filter></defs>
     <path d={path} className="snake-rail-shadow" />
     <path d={path} className="snake-rail" />
     <path d={path} className="snake-light snake-halo" filter="url(#road-glow)" />
     <path d={path} className="snake-light" />
    </svg>
    {stages.map((item, i) => {
     const Mark = item.icon; return <button key={item.id} id={`roadmap-stop-${i}`} className={`snake-stop ${selected === i ? 'selected' : ''}`} style={{ left: positions[i][0] + '%', top: positions[i][1] + '%' }} role="tab" aria-selected={selected === i} aria-controls="roadmap-detail" tabIndex={selected === i ? 0 : -1} onClick={() => select(i)} onKeyDown={e => { let next = i; if (['ArrowRight', 'ArrowDown'].includes(e.key)) next = (i + 1) % stages.length; else if (['ArrowLeft', 'ArrowUp'].includes(e.key)) next = (i + stages.length - 1) % stages.length; else if (e.key === 'Home') next = 0; else if (e.key === 'End') next = stages.length - 1; else return; e.preventDefault(); select(next, true) }}>
      <span className="stop-orbit" /><span className="stop-core"><Mark size={22} /></span><span className="stop-caption"><strong>{localize(item.label)}</strong></span>
     </button>
    })}
   </div>
   <div className="roadmap-detail layer-frame" id="roadmap-detail" role="tabpanel" aria-labelledby={`roadmap-stop-${selected}`} tabIndex={0}>
    <div className="roadmap-detail-top"><span className="planned-pill">{localize("Planned")}</span></div>
    <motion.div key={stage.id} initial={{ opacity: 0, y: reduced ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .25 }}>
     <span className="roadmap-detail-icon"><Icon size={28} /></span><h3>{localize(stage.title)}</h3><p>{localize(stage.description)}</p><span className="detail-label">{localize("COMPLETION CHECKS")}</span><ul>{stage.checks.map(check => <li key={check}><Check size={14} />{localize(check)}</li>)}</ul>
     <a className="text-link" href={'/docs#' + stage.link}>{localize("Read the approach")}</a>
    </motion.div>
    <div className="roadmap-step-controls"><button aria-label={localize("Previous milestone")} disabled={selected === 0} onClick={() => select(selected - 1)}>{localize("Previous")}</button><button aria-label={localize("Next milestone")} disabled={selected === 5} onClick={() => select(selected + 1)}>{localize("Next")}</button></div>
   </div>
  </div>
  <p className="roadmap-note">{localize(note)}</p>
 </section>;
}
