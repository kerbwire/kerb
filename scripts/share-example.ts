/** The README example uses fictional prices and needs no wallet or market feed. */
import { strict as assert } from 'node:assert';
import { perTokenToPerShare, pricePerToken, sharesPerToken } from '../src/normalize/units';

const quotes = [
  { issuer: 'A', tokenUSD: '60', shares: '0.50' },
  { issuer: 'B', tokenUSD: '110', shares: '1.00' },
];

const [a, b] = quotes.map(({ issuer, tokenUSD, shares }) => {
  const price = perTokenToPerShare(pricePerToken(tokenUSD), sharesPerToken(shares));
  console.log(`${issuer}    $${tokenUSD} / ${shares} = $${price.toFixed(2)} per share`);
  return price;
});
assert.equal(a.toFixed(2), '120.00');
assert.equal(b.toFixed(2), '110.00');
console.log(`B costs $${a.minus(b).toFixed(2)} less per share before fees and gas.`);
