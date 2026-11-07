import { generatePrivateKey } from 'viem/accounts';
import { setEnvForTests } from '../src/config/env';

// Ephemeral keys are generated only for offline tests.
setEnvForTests({
  DATABASE_URL: 'memory',
  KERB_FEE_BPS: '10',
  KERB_FEE_RECIPIENT: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  RECEIPT_SIGNER: 'env',
  RECEIPT_SIGNER_PRIVATE_KEY: generatePrivateKey(),
  ROUTING_ENABLED: 'true',
  TRUST_GEO_HEADER: 'true',
  ADMIN_TOKEN: 'test-admin-token-0123456789abcdef',
  ENABLED_TICKERS: 'AAPL,NVDA,TSLA,SPY,QQQ',
});
