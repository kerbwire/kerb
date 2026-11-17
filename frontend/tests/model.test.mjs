import test from 'node:test';
import assert from 'node:assert/strict';
import { decimal,rawUnits,findAsset,errorMessage } from '../src/live.ts';

test('financial display preserves exact decimal and base-unit values',()=>{
 assert.equal(decimal('12345678901234567890.123456789012345678'), '12,345,678,901,234,567,890.123456789012345678');
 assert.equal(decimal('1.234e-12'), '1.234e-12');
 assert.equal(decimal(null), '—');
 assert.equal(decimal('NaN'), '—');
 assert.equal(rawUnits('123456789012345678901234567890', 18), '123,456,789,012.34567890123456789');
 assert.equal(rawUnits('1', 6), '0.000001');
 assert.equal(rawUnits('12', 0), '12');
 assert.equal(rawUnits('-1', 6), '—');
 assert.equal(rawUnits('1', -1), '—');
});
test('canonical ticker lookup is case insensitive and never substitutes unknown assets',()=>{
 const assets=[{ticker:'AAPL'},{ticker:'NVDA'}];
 assert.equal(findAsset(assets,' nvda ')?.ticker,'NVDA');
 assert.equal(findAsset(assets,'unknown'),undefined);
 assert.equal(findAsset(assets,null),undefined);
});
test('service errors retain their code and message',()=>{
 const error=Object.assign(new Error('Not available'),{code:'REGION_UNKNOWN'});
 assert.equal(errorMessage(error),'REGION_UNKNOWN: Not available');
 assert.equal(errorMessage(new Error('Failed to fetch')),'Failed to fetch');
 assert.equal(errorMessage(null),'The service is unavailable. Please try again.');
});
