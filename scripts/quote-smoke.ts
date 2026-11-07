/** Live read-only smoke test: prints comparison quotes from mainnet. No transactions. */
import { getQuote } from '../src/quote/engine';

const cases: [string, 'buy' | 'sell', string][] = process.argv[2]
  ? [[process.argv[2], (process.argv[3] as 'buy' | 'sell') ?? 'buy', process.argv[4] ?? '100']]
  : [['TSLA', 'buy', '250'], ['SPY', 'sell', '0.5'], ['AAPL', 'buy', '1000'], ['QQQ', 'buy', '500']];

for (const [t, side, amt] of cases) {
  const q = await getQuote({ ticker: t, side, amount: amt });
  console.log(`\n${t} ${side} ${amt}  reference mid ${q.reference?.mid ?? 'n/a'} (age ${q.reference?.staleSeconds ?? '?'}s)`);
  for (const r of q.routes) {
    console.log(
      `  ${r.symbol.padEnd(7)} ${r.routeLabel.padEnd(36)} shares ${r.expectedShares.padEnd(16)} exec $${r.execPricePerShare} ` +
      `all-in $${r.allInPricePerShare} prem ${r.premiumBps}bps impact ${r.impactBps}bps fee $${r.kerbFee.usd} gas $${r.gas.usd}` +
      (r.expectedNetUsd ? ` net $${r.expectedNetUsd}` : '') + (r.flags.length ? ` [${r.flags.join(',')}]` : ''),
    );
  }
  for (const f of q.refusals) console.log(`  refused ${f.symbol}: ${f.code} - ${f.detail}`);
}
