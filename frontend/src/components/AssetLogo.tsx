const tokenLogos:Record<string,[string,string]>={
 AAPL:['markets/aapl.png','market'],NVDA:['markets/nvda.png','market'],TSLA:['markets/tsla.png','market'],
 SPY:['markets/spy.png','market'],QQQ:['markets/qqq.png','market'],META:['markets/meta.png','market'],
 GOOGL:['markets/googl.png','market'],MSTR:['markets/mstr.png','market'],CRCL:['markets/crcl.png','market'],
 SPCX:['markets/spcx.png','market'],GME:['markets/gme.png','market'],AMZN:['markets/amzn.png','market'],
 MSFT:['markets/msft.png','market'],COIN:['markets/coin.png','market'],PLTR:['markets/pltr.png','market'],
 USDY:['ondo.svg','light'],syrupUSDC:['syrupusdc.svg','dark']
};
const issuerLogos:Record<string,[string,string]>={Robinhood:['robinhood.png','dark'],'Ondo GM':['ondo.svg','light'],xStocks:['xstocks-white.svg','dark'],Dinari:['dinari.png','light'],'Paxos Gold':['paxg.svg','light'],'Tether Gold':['xaut.svg','light'],Maple:['maple.svg','dark']};
export function AssetLogo({ticker,className=''}:{ticker:string,className?:string}){
 if(ticker==='XAU')return <span className={`asset-logo gold-pair ${className}`} aria-label="PAX Gold and Tether Gold"><img src="/logos/paxg.svg" alt="PAX Gold"/><img src="/logos/xaut.svg" alt="Tether Gold"/></span>;
 const logo=tokenLogos[ticker];
 if(!logo)return <span className={`asset-logo logo-unknown ${className}`} aria-label={ticker}>{ticker.slice(0,2)}</span>;
 return <span className={`asset-logo logo-${logo[1]} ${className}`}><img src={'/logos/'+logo[0]} alt=""/></span>;
}
export function IssuerLogo({issuer}:{issuer:string}){const logo=issuerLogos[issuer];return logo?<span className={`issuer-logo logo-${logo[1]}`}><img src={'/logos/'+logo[0]} alt=""/></span>:null}
