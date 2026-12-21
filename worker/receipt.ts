// Separate Cloudflare Worker. No database, customer data, RPC, token approvals, transfers or external requests.
import { bytesToHex, hexToBytes, toHex, type Hex } from 'viem';
import { privateKeyToAddress, signMessage } from 'viem/accounts';
import { SIGN_PATH, checkReceiptRequest, digestPattern } from '../src/receipts/worker-auth';

type Bindings = { KERB_RECEIPT_SIGNING_KEY: string; WORKER_RECEIPT_AUTH: string };
// Initialize viem's account library once per isolate. Refuse its public example address.
const exampleAddress = privateKeyToAddress(toHex(1n, { size: 32 }));
const headers = { 'content-type': 'application/octet-stream', 'cache-control': 'private, no-store' };
const refused = () => new Response(null, { status: 403, headers });

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method !== 'POST' || url.protocol !== 'https:' || url.pathname !== SIGN_PATH || url.search ||
          request.headers.has('origin') || request.headers.has('content-encoding') ||
          request.headers.get('content-type') !== 'application/octet-stream' ||
          request.headers.get('content-length') !== '32' || !request.body) return refused();
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.length !== 32) return refused();
      const digest = bytesToHex(bytes);
      if (!await checkReceiptRequest(env.WORKER_RECEIPT_AUTH, digest, request.headers, Date.now())) return refused();
      const key = env.KERB_RECEIPT_SIGNING_KEY as Hex;
      if (!digestPattern.test(key) || key.slice(2) === env.WORKER_RECEIPT_AUTH ||
          privateKeyToAddress(key) === exampleAddress) return refused();
      // Only the EIP-191 message API. An identical short-lived replay can sign only the same bytes.
      const signature = await signMessage({ privateKey: key, message: { raw: digest } });
      return new Response(Uint8Array.from(hexToBytes(signature)), { headers });
    } catch {
      // Provider errors can contain request data. No exceptions, identifiers or logs leave the Worker.
      return refused();
    }
  },
};
