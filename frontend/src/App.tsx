import { localize } from './locale';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import { Pause, Play } from 'lucide-react';
import { Home } from './Home';
import { parseReview } from '../../src/markets/review';
import { Dashboard } from './Dashboard';
import { DocsPage } from './Docs';
import { AgentsPage } from './AgentsPage';
import { MotionContext } from './components/motion';
import { readStartupConfig } from './dashboard/marketRequests';
import { WalletLifecycle, type WalletView } from './wallet-lifecycle';
import type { WalletSession } from './wallet';
import type { ApiConfig } from '../../src/client';
export function navigate(to:string){history.pushState(null,'',to);window.dispatchEvent(new PopStateEvent('popstate'));}
function anchorFor(hash:string){try{return hash?document.getElementById(decodeURIComponent(hash.slice(1))):null}catch{return null}}
function focusAnchor(anchor:HTMLElement){anchor.scrollIntoView({behavior:'instant'});if(!anchor.hasAttribute('tabindex'))anchor.setAttribute('tabindex','-1');anchor.focus({preventScroll:true})}
export default function App(){
 const [url,setUrl]=useState(location.pathname+location.search);
 const [paused,setPaused]=useState(false);
 const [config,setConfig]=useState<ApiConfig|null>(null);
 const [lifecycle]=useState(()=>new WalletLifecycle(window,()=>window.sessionStorage));
 const [walletView,setWalletView]=useState<WalletView>({wallets:[],wallet:null,pending:false,busy:false,message:''});
 const wallet=walletView.wallet;
 const onWallet=useCallback((next:WalletSession|null,expected:WalletSession|null)=>{if(!next&&expected)lifecycle.invalidate(expected)},[lifecycle]);
 useEffect(()=>{const unsubscribe=lifecycle.subscribe(setWalletView);lifecycle.start();let active=true;readStartupConfig().catch(()=>null).then(value=>{if(active){setConfig(value);lifecycle.setConfig(value)}});return()=>{active=false;unsubscribe()}},[lifecycle]);
 const [hash,setHash]=useState(location.hash);
 const previousPath=useRef<string|null>(null);
 useEffect(()=>{const onPop=()=>{setUrl(location.pathname+location.search);setHash(location.hash)};window.addEventListener('popstate',onPop);window.addEventListener('hashchange',onPop);const onLink=(e:MouseEvent)=>{const a=e.target instanceof Element?e.target.closest('a'):null;if(a&&a.origin===location.origin&&!a.hasAttribute('download')&&!a.target&&!e.defaultPrevented&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey&&e.button===0){e.preventDefault();const to=a.pathname+a.search+a.hash;if(to===location.pathname+location.search+location.hash){const anchor=anchorFor(a.hash);if(anchor)focusAnchor(anchor)}else navigate(to)}};document.addEventListener('click',onLink);return()=>{window.removeEventListener('popstate',onPop);window.removeEventListener('hashchange',onPop);document.removeEventListener('click',onLink);};},[]);
 useEffect(()=>{const path=url.split('?')[0];const names:Record<string,string>={'/':'Compare issuer quotes','/dashboard':'Overview','/dashboard/compare':'Compare','/dashboard/baskets':'Stock Baskets','/dashboard/after-hours':'24/7 Tape','/dashboard/watchlist':'Watchlist','/dashboard/receipts':'Receipts','/agents':'AI Agents','/docs':'Field guide','/privacy':'Privacy','/terms':'Terms'};document.title=`${names[path]||'Not found'} — KERB AGENTS`;const changed=previousPath.current!==null&&previousPath.current!==path;previousPath.current=path;const anchor=anchorFor(hash);if(anchor)focusAnchor(anchor);else if(changed){window.scrollTo({top:0,behavior:'instant'});const main=document.querySelector<HTMLElement>('main');if(main){if(!main.hasAttribute('tabindex'))main.setAttribute('tabindex','-1');main.focus({preventScroll:true})}}},[url.split('?')[0],hash]);
 return <MotionConfig reducedMotion="user"><MotionContext.Provider value={paused}><a className="skip-link" href="#main">{localize("Skip to content")}</a>{url.startsWith('/dashboard')?<Dashboard key={parseReview(url) ? url : undefined} url={url} wallet={wallet} onWallet={onWallet} lifecycle={lifecycle} walletView={walletView}/>:url==='/agents'||url.startsWith('/agents?')?<AgentsPage config={config}/>:url.startsWith('/docs')||url.startsWith('/privacy')||url.startsWith('/terms')?<DocsPage path={url} config={config}/>:url==='/'||url.startsWith('/?')?<Home config={config}/>:<DocsPage path="/not-found" config={config}/>}{!url.startsWith('/dashboard') && <button className="motion-control" onClick={()=>setPaused(!paused)} aria-label={paused?localize("Play ambient motion"):localize("Pause ambient motion")} title={paused?localize("Play ambient motion"):localize("Pause ambient motion")}>{paused?<Play size={13}/>:<Pause size={13}/>}</button>}</MotionContext.Provider></MotionConfig>
}
