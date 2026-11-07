/** Live read-only depth ladder. Usage: bun scripts/depth-smoke.ts [TICKER] */
import { getDepth } from '../src/quote/depth';

const d = await getDepth(process.argv[2] ?? 'TSLA');
console.log(`${d.ticker} reference ${d.reference?.mid ?? 'n/a'}`);
for (const l of d.listings) {
  if (l.unavailable) { console.log(`  ${l.symbol}: ${l.unavailable}`); continue; }
  for (const lv of l.levels) {
    console.log(`  ${l.symbol.padEnd(7)} $${lv.usd.padEnd(6)} buy ${lv.buyPerShare ?? '—'} (${lv.buyVsRefBps ?? '—'} bps vs ref, impact ${lv.buyImpactBps ?? '—'})  sell ${lv.sellPerShare ?? '—'} (${lv.sellVsRefBps ?? '—'} bps, impact ${lv.sellImpactBps ?? '—'})  via ${lv.buyRoute ?? '—'}`);
  }
}
