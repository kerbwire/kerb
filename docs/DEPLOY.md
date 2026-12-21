# Kerb release and recovery

Production uses two services. The [main website](https://kerbfi.com/v1/config) serves data and connects the dashboard to the [trading API](https://trade.kerbfi.com/v1/config) for eligible users. Read the [live status guide](AUDIT.md#check-live-trading) and [dated record](evidence/README.md#mainnet-trading) before comparing deployments.

The comparison process keeps `DATA_ONLY=true`, `ROUTING_ENABLED=false` and `TESTER_MODE=false`. Both services opt into the dashboard connection through `CUSTOMER_ORIGIN_ENABLED=true`. The trading service retains independent routing, pause, eligibility and receipt controls. Follow the approval and activation procedure in section 4 for a new deployment.

## 1. Prepare each environment

- Use managed Postgres with backups and point-in-time recovery. Set an explicit `DATABASE_URL`. Keep public data, staging and closed trade tests on separate databases and credentials. Migrations run transactionally on startup by default. A dedicated runtime role can instead use `KERB_SCHEMA_MODE=verify` after an owner applies the migrations. The API refuses to start if the migration names differ from the release.
- Use dRPC as the single RPC provider. Supply dedicated network-specific endpoints via `RHC_RPC_URL` for Robinhood Chain and `BSC_RPC_URL`/`ETH_RPC_URL` for Ondo oracle reads and cross-checks. Set usage alerts; the public defaults are for local testing. Never expose authenticated URLs to browsers or put them in monitor labels. Kerb advertises only the public dRPC Robinhood Chain URL to wallets.
- Set `NODE_ENV=production`, `TRUST_GEO_HEADER=true` and independent, random `EDGE_ORIGIN_TOKEN` and `ADMIN_TOKEN` in the secret store (`openssl rand -hex 32` for each). Configure the origin token only on the origin and the trusted proxy. Issue operator credentials through the private ingress, not the public site.
- Keep the application port private and reachable only by the proxy. On **every** forwarded request discard visitor-supplied `x-kerb-origin-token`, `cf-connecting-ip` and `GEO_HEADER` (default `cf-ipcountry`). Set the shared token, verified visitor IP and country from the edge's own connection metadata, never from `X-Forwarded-For` supplied by a visitor. Use TLS. For a Cloudflare setup use its verified visitor metadata and a private tunnel or locked-down origin; don't use a publicly reachable alternate origin hostname.
- Disable edge caching on `/v1`, `/mcp`, `/admin` and descendants. Deny public `/admin` access at the proxy; a separate VPN or access-controlled ingress can reach `/admin` and still needs the bearer token. Reject bodies over 64 KiB, bound body-read/idle time and rate-limit market reads at the edge. The app's trading limits are per process, not shared across replicas.
- Probe `GET /v1/health` for liveness without secrets. The endpoint avoids RPC, KMS and DB calls. Use `/v1/config`, `/v1/eligibility` and `/v1/history/TSLA` through the edge to check readiness.

For a single trading API instance running its own confirmation worker, set `SINGLE_PROCESS_TRACKING=true` and `RUN_WORKER=true`. The worker checks Postgres at startup, wakes on submissions and manual rechecks, and schedules the next durable retry using the database clock. An empty queue gets a safety sweep every 15 minutes. Keep the default short poll for multiple writers, overlapping replicas or a separate worker. Keep only one writer active across deployment handovers. The separate monitor and history recorder have their own schedules. A database polled every minute cannot scale to zero. For one writer with no recorder, see the idle option below.

Assign the holders in the [authority matrix](../SECURITY.md#kerb-authorities) before granting any operator or deployment access.

## 2. Build and identify a candidate

From a checkout of the release commit (Bun 1.4.5, Node 24, pnpm 11.25.0):

```bash
bun --no-env-file install --frozen-lockfile --ignore-scripts
pnpm --dir frontend install --frozen-lockfile --ignore-scripts
bun --no-env-file test --isolate ./test
bun run typecheck
pnpm --dir frontend test
bun --no-env-file test ./frontend/tests/*.test.ts ./frontend/tests/*.test.tsx
pnpm --dir frontend build
bun --no-env-file scripts/postgres-smoke.ts "$LOCAL_PG_URL" --restore    # disposable loopback Postgres only
DATA_ONLY=true bun --no-env-file scripts/verify-chain.ts --check    # live reads, no edits
DATA_ONLY=false KERB_FEE_BPS=0 bun --no-env-file scripts/simulate-mainnet.ts  # eth_call, no sends
```

Export only the required read-only RPC settings. If activating trading with a fee, also simulate with the exact approved fee bps and recipient. Inspect desktop/mobile at a staged `/dashboard/compare?ticker=TSLA`; a successful build alone does not verify the app renders. Stop on failures. The data launch requires the catalog and current registry checks; before opening trading, retain successful simulation evidence for all enabled paths and follow §4.

Build from a committed tree, not a working directory that might contain secrets or unstaged changes. Set `KERB_IMAGE_REPO` to a local or approved registry repository:

```bash
bash scripts/release.sh build "$KERB_IMAGE_REPO" HEAD
```

This builds `linux/amd64` from `git archive`, checks the embedded SHA and effective non-root user, and prints the local image ID without publishing. If you received a source tarball instead of a clone, unpack it into an empty directory and run `docker buildx build --platform linux/amd64 --load --build-arg KERB_COMMIT="$sha" -t "$KERB_IMAGE_REPO:$sha" .` with the full SHA from the handoff.

When authorized to publish, push the explicit `$KERB_IMAGE_REPO:$sha` and obtain its manifest digest with `docker buildx imagetools inspect "$KERB_IMAGE_REPO:$sha"`. Record the full commit, platform and pushed digest. Deploy **`KERB_IMAGE_REPO@sha256:…`**, not from a mutable branch, upload or tag. Compare the running artifact digest in the host's deployment record (including the platform manifest if applicable) with the pushed digest. The health SHA checks which source the image claims; it does not replace the independent digest check.

Keep a release record outside published assets: scope and commit/tag, image and digest, profile/regions and approved gate IDs, expected signer and fee settings if used, owner/backup contacts, previous compatible digest, and links to current checks and restore/alert evidence. Do not include secret values.

The container serves only compiled frontend assets and the API. Do not publish the source checkout, docs, design handoff or `.env`. Keep UI/API same-origin.

## 3. Launch the information site

For Docker on a single host, preload the Linux image by manifest digest, place it on the private database network, and start the data profile:

```bash
bash scripts/release.sh start "$IMAGE_BY_DIGEST" "$sha" "$ORIGIN_ENV_FILE" "$DB_NETWORK" 8787
```

For a local rehearsal, use the full `sha256:…` image ID from `build`. The secret directory and env file should be accessible only to the release operator; let Docker read the file, don't source it. The command sets the data-only flags and binds the origin to `127.0.0.1`. It refuses a mutable or mismatched image, enables restart after a successful startup probe, and removes only its own failed container. For replacement, stage on a different port, verify from the intended ingress, and switch that ingress to the verified port. Never point it straight at the Docker network or expose the origin.

1. Open only the proxy hostname after staging. Without its token the private origin must refuse everything except health. On the public hostname confirm `/admin` is denied and the three trade settings match §1.
2. Run `bun --no-env-file scripts/verify-release.ts "$PUBLIC_ORIGIN" "$sha" "$EXPECTED_COUNTRY"` from the same release checkout. Use the actual two-letter country of the smoke runner. It checks the fingerprint, profile, chain, router, Permit2, USDG, full catalog, edge geography and a DB-backed read. Test known/unknown country handling on staging through trusted proxy fixtures, not by trusting a country header sent by an internet client.
3. Load the comparison, fetch a `$1` TSLA buy quote, and confirm live prices or clearly explained refusals, no wallet action and no fee/signing key advertised. Confirm the expected issuers are quoteable when upstreams are healthy and that premium history gets a fresh point within three recorder intervals. Limit each service to one recorder (`RUN_RECORDER=false` on replicas that do not record).
4. Assign a release operator and backup on-call. Record commit/digest, environment profile, smoke outputs, backup/restore result and prior rollback digest. Complete the alert drill below before publishing the URL.

### Alerting and delivery drill

Run `bun --no-env-file scripts/monitor.ts` under supervision outside the API process, with restart and an independent check for a missing monitor process. Inject `KERB_MONITOR_ORIGIN` (the trusted edge URL), `KERB_MONITOR_COMMIT` (full SHA), `KERB_MONITOR_DB_URL` (read-only identity), and `KERB_MONITOR_WEBHOOK` (HTTPS incident receiver that accepts JSON and returns 2xx after accepting the notification). Do not place secrets in the command line or publish the webhook URL.

Grant the dedicated monitor role only database `CONNECT`, schema access and the necessary columns. In the selected database, after migrations:

```sql
GRANT USAGE ON SCHEMA public TO kerb_monitor;
GRANT SELECT (status, created_at) ON public.submissions TO kerb_monitor;
GRANT SELECT (ticker, ts) ON public.premium_obs TO kerb_monitor;
GRANT SELECT (id, action) ON public.audit_log TO kerb_monitor;
```

The monitor polls every minute. Set `RECORDER_INTERVAL_S` on both the recorder and the monitor to the same value. Alert on three consecutive failures of liveness/commit or DB access, a pending submission older than ten minutes, a missing TSLA recorder point or one older than the recording interval plus one minute (three minutes minimum), and a missing TSLA reference or one older than 15 minutes during scheduled US market hours. TSLA is a canary, not an all-listings check. Use `KERB_MONITOR_EXPECT_HISTORY=false` only on a staging database or a deployment intentionally without a recorder. Pause, unpause and gate changes are posted without actor, reason or user data. Alerts retry if not accepted; review `audit_log` after monitor downtime, since its cursor is in memory.
The recorder freshness check uses PostgreSQL's clock.

#### Optional idle monitoring for one dedicated trade instance

Leave the default monitor on for multiple writers, replicas, ongoing recording or a requirement for one-minute direct database probes. For one trade API with an in-process worker and no recorder, use the following profile after testing it privately.

1. Apply migrations as the owner of an isolated database. Run [trade-roles.sql](../scripts/trade-roles.sql) once as owner. It creates two roles with login disabled, and a view exposing only two queue flags. Use the database provider's secure credential flow to give each service its own login. Never deploy an owner credential. Use direct TLS connections with `sslmode=verify-full` for Neon.
2. Set `KERB_SCHEMA_MODE=verify`, `RUN_WORKER=true`, `SINGLE_PROCESS_TRACKING=true` and `RUN_RECORDER=false` on the trade API using `kerb_trade`. Run the monitor separately as `kerb_monitor` with `KERB_MONITOR_EXPECT_HISTORY=false`. This observer has no access to trade rows. Do not give it the app credentials.
3. Set the same dedicated, random `KERB_MONITOR_ACTIVITY_TOKEN` on those two services only. Use 32 random bytes encoded as hex. Preserve authorization and `X-Kerb-Probe` through the HTTPS edge, disable caching, and redact both headers. The observer checks the release every minute and requests only the TSLA reference age during market hours. It skips SQL only after observing an empty queue and no outstanding database or audit delivery. Only the authenticated monitor receives a random activity marker. It changes after every database operation, including worker sweeps, failures and commits. A busy writer, changed revision, bad or replayed reply, failed query, restart or outstanding settlement forces direct checks. This also covers confirmations awaiting receipts. `--once` always queries the database.
4. During complete inactivity a database-only outage or out-of-process change can take up to 16 minutes to reach a direct probe, then two more failed polls to alert, plus request latency. A missing or invalid marker triggers minute polling. Review this delay with both operators. Do not rely on this mode when another process can write. The worker sweeps every 15 minutes, so a typical idle database and observer wake together. With [Neon Free](https://neon.com/docs/introduction/plans), six active minutes per sweep at 0.25 CU over 31 days models 74.4 CU-hours. Real traffic, scale-up, restarts, idle time and retries change that estimate. Track actual usage against the project's 100 CU-hours.
5. Run `bun --no-env-file scripts/monitor-receiver.ts` privately to test local delivery without credentials. A short-lived, loopback-only receiver accepts a single synthetic test. The receiver cannot notify operators. Before opening trades, repeat the delivery drill against a supervised incident destination.

#### Production alert drill

1. Run `bun --no-env-file scripts/monitor.ts --test-delivery` and verify that the primary and backup receive the test incident. A 2xx alone does not prove the page reached a person.
2. Run `bun --no-env-file scripts/monitor.ts --once`; match the delivered probe result to the selected release. On disposable staging, pause and resume, age a recorder point or pending record, and verify delivered alert and recovery. Never create a pending trade or modify history on production for a drill.
3. Configure separate provider alarms for DB storage (80%) and backups, RPC budget/availability, quote refusals and sign-in or role changes at the operator ingress and managed signer. The app has no custody or keeper wallet to monitor. On a trade-safety incident, the on-call uses the pause and recovery steps in §5.

## 4. Activate trading only after approval is registered

### Locked trading checks

Keep the comparison service separate. Prepare a private, single-instance trading service from the approved source using the Dockerfile, a full 40-character `KERB_COMMIT` build argument, `/v1/health` for liveness and no public origin. Start with routing disabled. Supply the production settings listed here and in §1 through secret storage. Use a separate database with recovery enabled. For Neon, use a direct TLS connection with `sslmode=verify-full`. Never supply a tester key to a public trading deployment.

- Start with `NODE_ENV=production`, `DATA_ONLY=false`, `TESTER_MODE=false`, `ROUTING_ENABLED=false`, `TRUST_GEO_HEADER=true`, an explicitly configured remote signer and an explicitly chosen fee. Use distinct operator and origin credentials.
- Run `bun --no-env-file scripts/trade-preflight.ts` for an offline configuration check. Add `--rpc` to perform one read-only chain ID check per network, even if other settings are still missing. It never requests wallet access. A passing network ID does not test method permissions, state overrides or capacity. The Robinhood Chain endpoint must also support the contract, gas, block, storage, nonce and receipt reads used by the app.
- With the signer configured, run the challenge below and verify the locked service through its trusted ingress with `bun --no-env-file scripts/verify-release.ts "$TRADE_ORIGIN" "$sha" "$EXPECTED_COUNTRY" trade-locked "$EXPECTED_SIGNER" "$APPROVED_FEE_BPS" "$APPROVED_FEE_RECIPIENT"`. Omit the recipient argument for zero fees. This checks the locked service before routing is enabled. Use the live `trade` check only from an approved location after activation. It must confirm that the service is unpaused and approval covers the actual country.
- Run `bun --no-env-file scripts/verify-chain.ts --check` and `bun --no-env-file scripts/simulate-mainnet.ts` on the approved build before opening routes. Stop on a failed registry check. Record the results privately.

### Receipt signing options

Choose one production signer. Do not reuse a tester account, customer wallet or fee recipient. Keep secrets outside the checkout and frontend. The comparison deployment uses no signer.

- **Cloudflare Worker** uses `RECEIPT_SIGNER=worker`. The private key exists in a separate Worker secret. Anyone with the power to deploy new Worker code could extract it. Keep the address empty and grant deploy access only to trusted operators. This key has different protections from a non-exportable KMS key.
- **AWS KMS** uses `RECEIPT_SIGNER=kms`, `RECEIPT_KMS_KEY_ID` and `AWS_REGION`. Restrict the service identity to `kms:GetPublicKey` and `kms:Sign` on one ECC_SECG_P256K1 signing key.
- **Circle** is an opt-in integration requiring an independent live challenge before use. Use a dedicated, empty Circle developer entity, one EVM externally owned account and no other wallets or services. Set `RECEIPT_SIGNER=circle` and supply `CIRCLE_RECEIPT_API_KEY`, `CIRCLE_RECEIPT_ENTITY_SECRET` (64 hexadecimal characters), `CIRCLE_RECEIPT_WALLET_ID` (UUID) and `CIRCLE_RECEIPT_ADDRESS` (independently recorded public address). Production requires a live key. Use a separate test entity and test credentials for local development. Never fund the signer. The credential pair can have broader provider powers than the two operations Kerb calls. Keep recovery materials with the designated operator, separate from the service. Review the provider terms, account permissions, costs and restrictions before enabling this profile.

Kerb fetches the [Circle entity public key](https://developers.circle.com/wallets/dev-controlled/entity-secret-management) and requests only [EIP-191 message signatures](https://developers.circle.com/api-reference/wallets/developer-controlled-wallets/sign-message) over 32-byte receipt digests or random challenges. No customer wallet, order, transaction or receipt body is sent to Circle. Each signature must verify locally against the configured signer and exact bytes. Eligibility checks share a successful availability check for at most one minute. Every new receipt still requires its own verified signature. An outage can delay a receipt after settlement. Keep tracking the original hash and never rebroadcast to obtain a receipt. Do not enable trades based only on an offline test or a configured address.

#### Separate receipt Worker

1. Start from the approved private commit. Build the single module with `bun --no-env-file build worker/receipt.ts --target=browser --format=esm --minify --outdir=worker/dist`. Review the [Worker](../worker/receipt.ts) and [configuration](../worker/wrangler.toml). Record the module digest independently from the trade service. The Worker has no transaction, RPC or payment interface. Do not attach it to the website's routes.
2. On a trusted operator machine generate one fresh, unfunded secp256k1 account with a vetted EVM account library. Save its public checksummed address independently. Store the 0x-prefixed lowercase private key only in the [Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/) `KERB_RECEIPT_SIGNING_KEY`. Never use a customer or treasury key. Use separate random 32 bytes encoded as lowercase hex without a prefix for `WORKER_RECEIPT_AUTH`. Keep these out of logs, command arguments, local environment files and Git. Use separate credentials for every deployment environment. Restrict deploy rights and retain an incident and rotation plan.
3. Use a dedicated Workers hostname with HTTPS and no other paths or bindings. Leave preview deployments and request-body logging off. Set `WORKER_RECEIPT_AUTH` on the Worker and trade API, and set `WORKER_RECEIPT_ORIGIN` and `WORKER_RECEIPT_ADDRESS` on the trade API. The origin must be exactly `https://<service>.<account>.workers.dev` with no trailing slash. The API refuses the Worker's private key. No signer settings belong on the comparison site or monitor.
4. Kerb authenticates the timestamp and 32-byte digest with HMAC-SHA256. The Worker signs the exact bytes as an EIP-191 message. A valid request can be replayed for the same digest within 30 seconds. An operator with the authentication secret can request signatures over arbitrary 32-byte messages. Treat the signing address as receipt-only and never fund it or grant it privileges. The signing service does not attest to the contents of a receipt or verify settlement on its own.
5. Keep routing locked. Run the signer challenge below, including after a cold start. Verify the pinned address, denial of unauthorized requests and actual CPU time in the hosted [Workers Free limits](https://developers.cloudflare.com/workers/platform/pricing/). Local timings cannot prove hosted CPU usage. On a mismatch or an outage, stop new orders, preserve submitted hashes and keep recovery running. Investigate before rotating either key. Keep previous trusted signer addresses and activation times for old receipts. Never retry a trade to fix a signature.

### Operator activation

1. Keep the originals outside the repo and never upload them to the public frontend or API. Verify the team's written approval covers the intended regions, mode, issuers and fee policy. Confirm who can revoke it and when a new version is needed. With routing disabled or paused, record the hash and exact approved regions through the authenticated operator ingress:

   ```bash
   # Inject ADMIN_TOKEN from the secret store; use the operator ingress as KERB_API_URL.
   bun --no-env-file scripts/admin.ts gate:add --regions "$APPROVED_REGIONS" --opinion "$SIGNED_OPINION" --signed-by "$APPROVER_ROLE"
   bun --no-env-file scripts/admin.ts gate:list
   ```

   Record returned gate IDs with the signed documents. The API refuses excluded/unknown regions. A row is not a replacement for the original approval or the wallet declaration.

2. A separate closed test uses `DATA_ONLY=false`, `TESTER_MODE=true`, `KERB_FEE_BPS=0`, no fee recipient and `RUN_RECORDER=false`. Assign only approved tester wallet/region pairs and use a separate receipt key. The trusted edge must report the tester's registered country. Public trading uses `TESTER_MODE=false`, a remote signer as described above and an independently verified receive-only fee wallet if fees are enabled.
   Before enabling routing, run `bun --no-env-file scripts/check-receipt-signer.ts "$EXPECTED_SIGNER"` in the private production trading environment. Use the independently recorded public signer address. The check makes one managed challenge signature after matching the address. It sends no transaction and stores no receipt.

3. Verify missing gate, excluded/unknown geography, missing or mismatched tester, missing declaration, pause and revocation in staging before activation. After successful simulations and operator approval, set `ROUTING_ENABLED=true`; use `bun --no-env-file scripts/verify-release.ts "$TRADE_ORIGIN" "$sha" "$EXPECTED_COUNTRY" trade "$EXPECTED_SIGNER" "$APPROVED_FEE_BPS" "$APPROVED_FEE_RECIPIENT"` (omit recipient for zero fees). For the closed profile use `"$TEST_ORIGIN" "$sha" - closed-test "$EXPECTED_TEST_SIGNER"` and separately check an approved wallet from its registered country. Obtain expected signer addresses independently of the API.
4. Follow [the acceptance checklist](ACCEPTANCE.md) within the approved test scope. Check exact token/amount/recipient/fee/minimum, final wallet simulation, canonical transaction, reconciliation and signed receipt. Verify affected listings/directions rather than extrapolating from TSLA. Two confirmations are not finality. Build recovery IDs do not prove settlement.

### Independent first settlement check

Use `bun --no-env-file scripts/verify-settlement.ts < "$PRIVATE_REVIEW_FILE"` in a private working environment with only the dedicated read-only `RHC_RPC_URL`. Supply one JSON object with `expected` and `receipt`. The signed `receipt` comes from the build status. Take `expected.signer` from the independent signer record, `txHash` from the wallet, and `wallet`, `payloadHash`, `listingId`, `side`, `totalIn`, `minOut`, `feeBps` and `feeRecipient` from the original wallet review. Amounts are raw integer strings. Use a numeric fee and JSON null for an absent fee recipient. Never generate the expected terms by copying the resulting receipt.

The check validates the signature and order terms locally before at most five read-only chain requests. It verifies the transaction and block, two confirmations, gas, net token transfers, minimum received and fees. It sends no transactions. Verify remaining allowances and finality separately. Keep the input private and review the same hash on any failure. A successful drill is not a customer transaction.

## 5. Pause, roll back or restore

- **Stop new trades:** `bun --no-env-file scripts/admin.ts pause "reason"`. Confirm a build is refused and config shows routing off. If operator ingress fails, turn `ROUTING_ENABLED=false` and redeploy, or block new build/refresh/finalize at the proxy. Leave status, receipt recovery and the worker running so original wallet hashes reconcile. An already signed or submitted transaction cannot be cancelled by Kerb. Resume only after investigating; use `unpause` once authorized.
- **Withdraw approval:** `bun --no-env-file scripts/admin.ts gate:revoke "$GATE_ID"`. An unknown or already revoked ID returns `LEGAL_GATE_NOT_FOUND`; inspect `gate:list` instead of blindly retrying. Check no other active approval covers the withdrawn region. Pause first if the affected scope is uncertain. Register replacement approvals separately.
- **Roll back:** preserve the current DB and record the failure/transaction hashes. Pin the prior known-good image digest **only if** it is compatible with the current schema and trusted ingress; otherwise use an already staged safe data-only image or take the service offline. Do not roll back migrations or overwrite the primary DB to roll back code. Recheck §3 before reopening traffic.
- **Restore drill:** take an encrypted backup through the provider or `PGSERVICE=kerb-primary pg_dump --format=custom --file "$BACKUP"`. Test it in a new, empty, isolated database with `PGSERVICE=kerb-restore pg_restore --exit-on-error --no-owner --no-privileges "$BACKUP"` (the restore service must name the scratch database). Keep routing, worker and recorder off. Compare migrations, settings, legal-gate and receipt counts and open a known receipt; check through a staged API. Record backup timestamp and actual restore duration, then remove the isolated copy according to the retention policy. Before a real cutover, determine which submissions arrived after the restore point and recover by their original hashes; never re-send trades from restored state.

## Registry maintenance

The registry retains the project catalog, not a promise of market liquidity. `DATA_ONLY=true bun --no-env-file scripts/verify-chain.ts --output /tmp/kerb-registry.json` generates a review candidate; inspect the changes before replacing the committed file. Routes whose applicable $5 price-impact probe cannot be verified are refused at quote and build re-quote time. A smaller trade that cannot use the probe still needs an executable quote and exact minimum protection.

## Information-only Railway profile

For a low-volume comparison site, use `RECORDER_INTERVAL_S=600` for ten-minute chart samples. A finer chart interval can contain empty buckets. The visitor board still refreshes on demand with a 30-second cache.

The information service keeps 370 days of market observations for the one-year chart. The chart labels the first available date when recorded history is shorter. The trading service keeps its existing 180-day default. Use a single recorder per database to keep the retention policy consistent.

The optional `scripts/information-server.ts` entry point serves the comparison site and read-only MCP on one public port. Build with the public snapshot revision as `KERB_COMMIT`. Set the container command to `bun --no-env-file scripts/information-server.ts`. Check `/v1/health` before cutover and confirm the release revision, assets, config, market JSON, history and tool list afterwards.

Cloudflare manages regional access. For authenticated proxy operation, configure the same confidential `EDGE_ORIGIN_TOKEN` at the proxy and service as described in section 1. Only authenticated requests can supply country metadata. Health checks require no token. Without that setting, the data-only site accepts direct public requests and ignores visitor-supplied location headers. It does no local IP geolocation. Verify origin protection before relying on proxy rules.

Use the production settings in section 1 with data mode explicitly enabled and routing explicitly disabled. The entry point requires the existing history schema and runs no migrations. It keeps the history recorder, excludes private records and operator routes, and refuses to boot in trading mode. Use a separate approved environment for transaction acceptance.

### Verify a tagged comparison release

The published [release list](https://github.com/kerbwire/kerb/releases) links each version to the comparison build checked at publication. The service may move to a later version. Check the revision before comparing files. The dashboard uses estimates, and public trading remains off. The free dRPC tier can throttle a network independently. Kerb leaves any affected estimate unavailable until a new conversion succeeds.

For Railway, supply the full public Git SHA as the Docker build argument `KERB_COMMIT`. Use the comparison command above with a health check on `/v1/health`. The comparison upload sets the default value of that argument in the staged Dockerfile, sets its final `CMD` to the information server and adds a Railway health check with a 180-second timeout. It omits Git metadata and the sample environment file. The application sources stay unchanged. After the first healthy deployment, obtain the image digest from the host and verify the commit and build time. Set `KERB_IMAGE_BINDING` to the public commit, UTC build timestamp and full image digest joined by `@` and redeploy **the same image**. Confirm the digest in the host record did not change. A missing binding or a different build returns a null digest. Never derive the provider digest from a source hash.

For the optional full browser comparison, build the frontend from the same tag with the locked dependencies. Run Python without optimization so assertions remain enabled. For a local check, download `kerb-release.json` from the relevant release, check out the release tag in a clean clone and run the following at its root. Set `RECORD` to the file path. This uses only public data.

```sh
python3 - "$RECORD" <<'PY'
from pathlib import Path
import hashlib, json, subprocess, sys, urllib.request
r = json.load(open(sys.argv[1]))
site = "https://kerbfi.com"
assert r["site"] == site and r["profile"] == "comparison-only"
assert subprocess.check_output(["git","rev-parse","HEAD"],text=True).strip() == r["commit"]
assert subprocess.check_output(["git","rev-parse","HEAD^{tree}"],text=True).strip() == r["tree"]
def sha(data):
    return hashlib.sha256(data).hexdigest()
def get(path):
    return urllib.request.urlopen(site + path, timeout=30).read()
files = ["bun.lock","bunfig.toml","package.json","tsconfig.json"]
files += [p.as_posix() for d in ("src","scripts","migrations") for p in Path(d).rglob("*") if p.is_file()]
manifest = "".join(sha(Path(p).read_bytes()) + "  " + p + "\n" for p in sorted(files))
assert sha(manifest.encode()) == r["serverSha256"]
health = json.loads(get("/v1/health"))
assert health["mode"] == "data" and health["receiptSigner"] is None
assert all(health[k] == r[k] for k in ("commit","builtAt","imageDigest","serverSha256","chainId"))
config = json.loads(get("/v1/config"))
assert config["routingEnabled"] is False and config["mode"] == "data"
assert config["receiptSigner"] is None and config["fee"]["bps"] == 0 and config["fee"]["recipient"] is None
assert all(health[k] == r[k] for k in ("version","staticSha256","staticFileCount"))
dist = Path("frontend/dist")
if dist.is_dir():
    assets = sorted(p.relative_to(dist).as_posix() for p in dist.rglob("*") if p.is_file())
    assert len(assets) == r["staticFileCount"]
    compiled = "".join(sha((dist/p).read_bytes()) + "  " + p + "\n" for p in assets)
    assert sha(compiled.encode()) == r["staticSha256"]
    print("Local browser build matches the full static manifest.")
else:
    print("No local browser build. Checking entry files and reported static manifest only.")
for path, expected in r["browserSha256"].items():
    assert path == "/" or path.startswith("/assets/")
    assert sha(get(path)) == expected
print("The current comparison service matches the release record.")
PY
```

The server manifest covers the application source, scripts, migrations and four build inputs. The entry hashes cover the HTML and directly referenced scripts and styles. Beginning with v0.2.0, a separate manifest includes every file under the compiled frontend, in relative path order, using the same per-file hash format. The release job compares both to the tested local build. The operator reports the hosting provider's image digest. These checks do not independently attest to the base layers or prove that the host is honest.

### Operator limits

The application validates its numeric settings before serving requests. The table describes code limits, not trading approval. The information-only command refuses routing and never charges a Kerb execution fee.

| Setting | Accepted values | Default |
| --- | --- | --- |
| Maximum order size in USD | 0.000001 through 5,000 | 5,000 |
| Maximum deviation from the reference price | 0–300 basis points | 300 |
| Maximum price impact | 0–100 basis points | 100 |
| Default slippage | 1–500 basis points | 50 |
| Kerb fee on a separately enabled trading service | 0–100 basis points | 10 |
| History interval | 30–86,400 whole seconds | 600 for the information server, 60 for the general API |
| HTTP port | 1–65,535 | 8787 |

Set the monitor interval explicitly to match the active recorder. Operators can select values in these ranges. A wider bound requires a code change. The [operator limit tests](../test/operator-limits.test.ts) exercise both service modes and both endpoints of each range. These restrictions do not impose a delay or require a second person to approve a deployment.
