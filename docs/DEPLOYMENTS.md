# Integration addresses

[Comparison release v0.3.0](https://github.com/kerbwire/kerb/releases/tag/v0.3.0) · [Access and control](CONTROLS.md) · [Source verification results](evidence/README.md). Listing an address here does not verify its code or current administrator.

Every on-chain entry below belongs to an external integration. This source declares no Kerb-owned smart contracts. Kerb operates off-chain software. Only Robinhood Chain has a wallet execution path. KyberSwap comparisons use Ethereum, BNB Smart Chain and Base. Jupiter comparisons use Solana. BNB also supplies oracle data.

The user signs wallet actions. Operators control routing and pauses. Fee recipients collect fees and receipt signers attest to records. Their deployment-specific public addresses are reported by `GET /v1/config` when configured. Check them independently. See [authorities](../SECURITY.md#kerb-authorities).

## Build and scope

- [Image](../Dockerfile) uses Bun 1.4.5, Node 24.22.3 and pnpm 11.25.0. Use frozen lockfiles and set `KERB_COMMIT` to the full source revision.
- [TypeScript](../tsconfig.json) 7.0.2 · ES2022 · ESNext · strict · no emit. No Kerb Solidity compiler or optimizer settings apply.
- Comparison profile uses `DATA_ONLY=true` and `ROUTING_ENABLED=false`. [Registry](../src/config/registry.rhc.json) block 143539857 · 2026-12-21T18:51:57.641Z. Runtime coverage can be narrower.
- Regenerate with `bun --no-env-file scripts/address-index.ts`. Append `--check` for an offline comparison. Live chain checks are separate. See [audit guide](AUDIT.md).

## Live deployments

| Service | Host / Role | Mode & Verification |
| --- | --- | --- |
| Comparison & console | [`https://kerbfi.com`](https://kerbfi.com) · [`https://www.kerbfi.com`](https://www.kerbfi.com) | `mode=data`, `routingEnabled=false`, optional customer trading UI bridge (`CUSTOMER_ORIGIN_ENABLED`) |
| Trading API & worker | [`https://trade.kerbfi.com`](https://trade.kerbfi.com) | `mode=trade`, `routingEnabled=true`, `fee.bps=0`, `rulesVersion=kerb-geo-2026-12-21`, Cloudflare WAF & edge origin auth |
| Live receipt signer (unfunded EOA) | Cloudflare Worker (`RECEIPT_SIGNER=worker`) | [`0x037595694273771780a245b85E746738109735c2`](https://robin.etherscan.io/address/0x037595694273771780a245b85E746738109735c2) · verify independently against `GET https://trade.kerbfi.com/v1/config` |

## External infrastructure

| Network | Role | Explorer |
| --- | --- | --- |
| Robinhood Chain 4663 | Uniswap Universal Router 2.1.2 · swap execution | [`0x204FAca1764B154221e35c0d20aBb3c525710498`](https://robin.etherscan.io/address/0x204FAca1764B154221e35c0d20aBb3c525710498) |
| Robinhood Chain 4663 | Uniswap Permit2 · token permissions | [`0x000000000022D473030F116dDEE9F6B43aC78BA3`](https://robin.etherscan.io/address/0x000000000022D473030F116dDEE9F6B43aC78BA3) |
| Robinhood Chain 4663 | Uniswap v4 PoolManager · shared pools | [`0x8366a39CC670B4001A1121B8F6A443A643e40951`](https://robin.etherscan.io/address/0x8366a39CC670B4001A1121B8F6A443A643e40951) |
| Robinhood Chain 4663 | Uniswap v4 Quoter · swap estimates | [`0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94`](https://robin.etherscan.io/address/0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94) |
| Robinhood Chain 4663 | Uniswap v4 StateView · pool state | [`0xF3334192D15450CdD385c8B70e03f9A6bD9E673b`](https://robin.etherscan.io/address/0xF3334192D15450CdD385c8B70e03f9A6bD9E673b) |
| Robinhood Chain 4663 | Uniswap v3 Factory · pool lookup | [`0x1f7d7550B1b028f7571E69A784071F0205FD2EfA`](https://robin.etherscan.io/address/0x1f7d7550B1b028f7571E69A784071F0205FD2EfA) |
| Robinhood Chain 4663 | Uniswap v3 QuoterV2 · swap estimates | [`0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7`](https://robin.etherscan.io/address/0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7) |
| Robinhood Chain 4663 | USDG · payment token | [`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`](https://robin.etherscan.io/address/0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168) |
| Robinhood Chain 4663 | Ondo StablePair hook · issuer conversion | [`0xd061f665d1c4816787FCeAa168FA66c59d3Abcc0`](https://robin.etherscan.io/address/0xd061f665d1c4816787FCeAa168FA66c59d3Abcc0) |
| Ethereum 1 | Ondo share oracle · cross-check | [`0x9BC39DB6fbB44B91a48b8D5A6C208B82B1741bE6`](https://etherscan.io/address/0x9BC39DB6fbB44B91a48b8D5A6C208B82B1741bE6) |
| BNB Smart Chain 56 | Ondo share oracle · primary | [`0xF4Fd8a1B412633e10527454137A29Db7Aa35F15e`](https://bscscan.com/address/0xF4Fd8a1B412633e10527454137A29Db7Aa35F15e) |
| Robinhood Chain 4663 | Chainlink ETH/USD · gas pricing | [`0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9`](https://robin.etherscan.io/address/0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9) |
| Robinhood Chain 4663 | Robinhood token beacon pin | [`0xe10b6f6B275de231345c20D14Ab812db62151b00`](https://robin.etherscan.io/address/0xe10b6f6B275de231345c20D14Ab812db62151b00) |
| Robinhood Chain 4663 | Robinhood implementation pin | [`0xb35490d6f9163DE4F80d88dc75c3516eb64C5aE2`](https://robin.etherscan.io/address/0xb35490d6f9163DE4F80d88dc75c3516eb64C5aE2) |
| Ethereum 1 | USDC · comparison currency | [`0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48`](https://etherscan.io/address/0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48) |
| BNB Smart Chain 56 | Binance-Peg USDC · comparison currency | [`0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d`](https://bscscan.com/address/0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d) |
| Base 8453 | USDC · comparison currency | [`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`](https://basescan.org/address/0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913) |
| Solana mainnet | USDC · comparison currency | [`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`](https://explorer.solana.com/address/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v) |
| Solana mainnet | Token-2022 · mint program | [`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`](https://explorer.solana.com/address/TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb) |
| Ethereum 1 | PAXG · Paxos Gold | [`0x45804880De22913dAFE09f4980848ECE6EcbAf78`](https://etherscan.io/address/0x45804880De22913dAFE09f4980848ECE6EcbAf78) |
| Ethereum 1 | XAUt · Tether Gold | [`0x68749665FF8D2d112Fa859AA293F07A622782F38`](https://etherscan.io/address/0x68749665FF8D2d112Fa859AA293F07A622782F38) |
| Ethereum 1 | syrupUSDC · Maple | [`0x80ac24aA929eaF5013f6436cdA2a7ba190f5Cc0b`](https://etherscan.io/address/0x80ac24aA929eaF5013f6436cdA2a7ba190f5Cc0b) |
| Base 8453 | syrupUSDC · Maple | [`0x660975730059246A68521a3e2FBD4740173100f5`](https://basescan.org/address/0x660975730059246A68521a3e2FBD4740173100f5) |
| Ethereum 1 | USDY · Ondo GM | [`0x96F6eF951840721AdBF46Ac996b59E0235CB985C`](https://etherscan.io/address/0x96F6eF951840721AdBF46Ac996b59E0235CB985C) |

## Robinhood Chain tokens

| Issuer | Token | Address | Chainlink feed or Ondo compliance |
| --- | --- | --- | --- |
| Robinhood | AAPL | [`0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9`](https://robin.etherscan.io/address/0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9) | [`0x6B22A786bAa607d76728168703a39Ea9C99f2cD0`](https://robin.etherscan.io/address/0x6B22A786bAa607d76728168703a39Ea9C99f2cD0) |
| Ondo | AAPLon | [`0x9Bf86418CaF2b7a939603d6c24219a77Bf7F9b33`](https://robin.etherscan.io/address/0x9Bf86418CaF2b7a939603d6c24219a77Bf7F9b33) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | NVDA | [`0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC`](https://robin.etherscan.io/address/0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC) | [`0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15`](https://robin.etherscan.io/address/0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15) |
| Ondo | NVDAon | [`0xf1b95AE4E7700b962714702EA53784Dc8492a856`](https://robin.etherscan.io/address/0xf1b95AE4E7700b962714702EA53784Dc8492a856) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | TSLA | [`0x322F0929c4625eD5bAd873c95208D54E1c003b2d`](https://robin.etherscan.io/address/0x322F0929c4625eD5bAd873c95208D54E1c003b2d) | [`0x4A1166a659A55625345e9515b32adECea5547C38`](https://robin.etherscan.io/address/0x4A1166a659A55625345e9515b32adECea5547C38) |
| Ondo | TSLAon | [`0xB197F36C25BA9b66960688882A4dC595C6b04309`](https://robin.etherscan.io/address/0xB197F36C25BA9b66960688882A4dC595C6b04309) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | SPY | [`0x117cc2133c37B721F49dE2A7a74833232B3B4C0C`](https://robin.etherscan.io/address/0x117cc2133c37B721F49dE2A7a74833232B3B4C0C) | [`0x319724394D3A0e3669269846abE664Cd621f9f6A`](https://robin.etherscan.io/address/0x319724394D3A0e3669269846abE664Cd621f9f6A) |
| Ondo | SPYon | [`0x533C5571ae586985E1FDDFAa24304284d970C62a`](https://robin.etherscan.io/address/0x533C5571ae586985E1FDDFAa24304284d970C62a) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | QQQ | [`0xD5f3879160bc7c32ebb4dC785F8a4F505888de68`](https://robin.etherscan.io/address/0xD5f3879160bc7c32ebb4dC785F8a4F505888de68) | [`0x80901d846d5D7B030F26B480776EE3b29374C2ae`](https://robin.etherscan.io/address/0x80901d846d5D7B030F26B480776EE3b29374C2ae) |
| Ondo | QQQon | [`0x300fE8a40701cE81460503fB886f9eD81A3B5e14`](https://robin.etherscan.io/address/0x300fE8a40701cE81460503fB886f9eD81A3B5e14) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | META | [`0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35`](https://robin.etherscan.io/address/0xc0D6457C16Cc70d6790Dd43521C899C87ce02f35) | [`0x7C38C00C30BEe9378381E7B6135d7283356D71b1`](https://robin.etherscan.io/address/0x7C38C00C30BEe9378381E7B6135d7283356D71b1) |
| Ondo | METAon | [`0x7b5026cfcB4De0cF3d9a39FE2A541514b71437A2`](https://robin.etherscan.io/address/0x7b5026cfcB4De0cF3d9a39FE2A541514b71437A2) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | GOOGL | [`0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3`](https://robin.etherscan.io/address/0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3) | [`0xF6f373a037c30F0e5010d854385cA89185AE638b`](https://robin.etherscan.io/address/0xF6f373a037c30F0e5010d854385cA89185AE638b) |
| Ondo | GOOGLon | [`0xe10cc5f0cd0C90322ebEB33e7757B2c9090146DC`](https://robin.etherscan.io/address/0xe10cc5f0cd0C90322ebEB33e7757B2c9090146DC) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | MSTR | [`0xec262a75e413fAfD0dF80480274532C79D42da09`](https://robin.etherscan.io/address/0xec262a75e413fAfD0dF80480274532C79D42da09) | [`0x396118bdFB181e6240E74D243F266B061c0edc3D`](https://robin.etherscan.io/address/0x396118bdFB181e6240E74D243F266B061c0edc3D) |
| Ondo | MSTRon | [`0x09dedC334fC47ab543e5D70C7FD9D2B1aea175bd`](https://robin.etherscan.io/address/0x09dedC334fC47ab543e5D70C7FD9D2B1aea175bd) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | CRCL | [`0xdF0992E440dD0be65BD8439b609d6D4366bf1CB5`](https://robin.etherscan.io/address/0xdF0992E440dD0be65BD8439b609d6D4366bf1CB5) | [`0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a`](https://robin.etherscan.io/address/0x6652eDf64bA3731C4F2D3ce821A0Fb1f1f6b482a) |
| Ondo | CRCLon | [`0x369C4748E98C153e9B7aDeBc3E71e9e2a5f60Dc0`](https://robin.etherscan.io/address/0x369C4748E98C153e9B7aDeBc3E71e9e2a5f60Dc0) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | SPCX | [`0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa`](https://robin.etherscan.io/address/0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa) | [`0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb`](https://robin.etherscan.io/address/0xB265810950ba6c5C0Ff821c9963014a56fD8Bffb) |
| Ondo | SPCXon | [`0x9B8294F24453379aa87C807ab82bf1d5722153Fc`](https://robin.etherscan.io/address/0x9B8294F24453379aa87C807ab82bf1d5722153Fc) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | GME | [`0x1b0E319c6A659F002271B69dB8A7df2F911c153E`](https://robin.etherscan.io/address/0x1b0E319c6A659F002271B69dB8A7df2F911c153E) | [`0x27C71df6A64fB476468EdF256CF72c038baB5B67`](https://robin.etherscan.io/address/0x27C71df6A64fB476468EdF256CF72c038baB5B67) |
| Ondo | GMEon | [`0xB094d0d3221D7F7a9F14b0f78C34CD38d7ACf6F2`](https://robin.etherscan.io/address/0xB094d0d3221D7F7a9F14b0f78C34CD38d7ACf6F2) | [`0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327`](https://robin.etherscan.io/address/0x57DF1e146c08F88E2f1DF1b4df03f0DD45181327) |
| Robinhood | AMZN | [`0x12f190a9F9d7D37a250758b26824B97CE941bF54`](https://robin.etherscan.io/address/0x12f190a9F9d7D37a250758b26824B97CE941bF54) | [`0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C`](https://robin.etherscan.io/address/0xD5a1508ceD74c084eBf3cBe853e2C968fB2a651C) |
| Robinhood | MSFT | [`0xe93237C50D904957Cf27E7B1133b510C669c2e74`](https://robin.etherscan.io/address/0xe93237C50D904957Cf27E7B1133b510C669c2e74) | [`0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E`](https://robin.etherscan.io/address/0x45C3C877C15E6BA2EBB19eA114Ea508d14C1Af2E) |
| Robinhood | COIN | [`0x6330D8C3178a418788dF01a47479c0ce7CCF450b`](https://robin.etherscan.io/address/0x6330D8C3178a418788dF01a47479c0ce7CCF450b) | [`0xA3a468A452940B7D6b69991207B508c609a98Ef2`](https://robin.etherscan.io/address/0xA3a468A452940B7D6b69991207B508c609a98Ef2) |
| Robinhood | PLTR | [`0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A`](https://robin.etherscan.io/address/0x894E1EC2D74FFE5AEF8Dc8A9e84686acCB964F2A) | [`0x820ABedFF239034956B7A9d2F0a331f9F075eB4c`](https://robin.etherscan.io/address/0x820ABedFF239034956B7A9d2F0a331f9F075eB4c) |

## Robinhood Chain pools

| Pair | Venue | Fee field | Tick spacing | Address or pool ID |
| --- | --- | --- | --- | --- |
| USDG / AAPL | v3 | 500 | — | [`0xAae0d815EE56e4092a5E5C2911E676Fea50B2d6D`](https://robin.etherscan.io/address/0xAae0d815EE56e4092a5E5C2911E676Fea50B2d6D) |
| USDG / AAPL | v3 | 3000 | — | [`0x783C9bbB765047CFdD2b84b92b2Ca9F11D34b7Ed`](https://robin.etherscan.io/address/0x783C9bbB765047CFdD2b84b92b2Ca9F11D34b7Ed) |
| USDG / AAPL | v3 | 10000 | — | [`0x3714aa8105DE1f384481B425788Af413748C1837`](https://robin.etherscan.io/address/0x3714aa8105DE1f384481B425788Af413748C1837) |
| USDG / AAPL | v4 | 3000 | 60 | `0xc748f4671a867db48b552f6b7650bf3255e05f80f00e3f7aad1b17ccb7898fdb` |
| AAPL / AAPLon | v4 StablePair | 8388608 | 1 | `0x67ba244f324e4f9f9b29e7e7cda4ceb4f071a7787779e16d994d65879933511e` |
| USDG / NVDA | v3 | 500 | — | [`0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3`](https://robin.etherscan.io/address/0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3) |
| USDG / NVDA | v3 | 3000 | — | [`0xB944cec30Bd4175855215D767ADC81F39e5f7E2B`](https://robin.etherscan.io/address/0xB944cec30Bd4175855215D767ADC81F39e5f7E2B) |
| USDG / NVDA | v3 | 10000 | — | [`0xc277560DF3689A401bA7deDd7626168b234Ceb5e`](https://robin.etherscan.io/address/0xc277560DF3689A401bA7deDd7626168b234Ceb5e) |
| USDG / NVDA | v4 | 3000 | 60 | `0x3bb34a44f1b2b5f32c034c38a53065a521a47b199700fa9bd19d60985ff24bf1` |
| NVDA / NVDAon | v4 StablePair | 8388608 | 1 | `0x4c71fa93d5a448afc030cfec54e1779ed1d2498c905569ee817eb5cadcbdc6fb` |
| USDG / TSLA | v3 | 500 | — | [`0xc4f0172D6ac8DD294Dd1137D047d5E1893760236`](https://robin.etherscan.io/address/0xc4f0172D6ac8DD294Dd1137D047d5E1893760236) |
| USDG / TSLA | v3 | 3000 | — | [`0xf4ACdAEEB7022862A763C9B1B885e11191c889E3`](https://robin.etherscan.io/address/0xf4ACdAEEB7022862A763C9B1B885e11191c889E3) |
| USDG / TSLA | v3 | 10000 | — | [`0xB349FB08C2712f3A70Bad40a4d006b68d67e888b`](https://robin.etherscan.io/address/0xB349FB08C2712f3A70Bad40a4d006b68d67e888b) |
| USDG / TSLA | v4 | 3000 | 60 | `0x8517f8071ae5b831b738052f12125e8e3d6c158b78728aa44ce3b25e5104d32e` |
| TSLA / TSLAon | v4 StablePair | 8388608 | 1 | `0x72a40fc68ed7fd97ec2210a38feba79ee72fb4292c70135b846d2e615b7d86e8` |
| USDG / SPY | v3 | 500 | — | [`0xa7Bb1AC63BBaB0C44316E6c8C455213441689167`](https://robin.etherscan.io/address/0xa7Bb1AC63BBaB0C44316E6c8C455213441689167) |
| USDG / SPY | v3 | 3000 | — | [`0xA43b424Bc609495AED4BCD88d654934b510B0aD9`](https://robin.etherscan.io/address/0xA43b424Bc609495AED4BCD88d654934b510B0aD9) |
| USDG / SPY | v4 | 100 | 1 | `0xe1ae6a4c6ccc9f037389a8d50a4f577bde1a9fe01d85d88ecbbd39955ce53288` |
| USDG / SPY | v4 | 3000 | 60 | `0xfe2a80bb5618fd14984b92ca6d45bf5ba67443ddb1435e28b2e48df2fc1526cd` |
| SPY / SPYon | v4 StablePair | 8388608 | 1 | `0xdb42a69b7c64037d22f5bf0fb2f406bcb1349aac536d9a5cfc034c6d7ffee56e` |
| USDG / QQQ | v3 | 500 | — | [`0xD60A5d14dB690B7Afad71F76B108071D7175597d`](https://robin.etherscan.io/address/0xD60A5d14dB690B7Afad71F76B108071D7175597d) |
| USDG / QQQ | v3 | 3000 | — | [`0xEbD78dcfc8a6b3A696f1E191aD1ff321f9579f79`](https://robin.etherscan.io/address/0xEbD78dcfc8a6b3A696f1E191aD1ff321f9579f79) |
| USDG / QQQ | v3 | 10000 | — | [`0x171D5761E63799B49C4F11ebE33dE2Addf13e51b`](https://robin.etherscan.io/address/0x171D5761E63799B49C4F11ebE33dE2Addf13e51b) |
| QQQ / QQQon | v4 StablePair | 8388608 | 1 | `0x062add5db5f564c8c6645f0136d0d71aa1e8ce671689a5eb96095321f25213ca` |
| USDG / META | v3 | 500 | — | [`0xBFEB2e8aDC8AD18878cB4c625e24030B9671E44D`](https://robin.etherscan.io/address/0xBFEB2e8aDC8AD18878cB4c625e24030B9671E44D) |
| USDG / META | v3 | 3000 | — | [`0x107a7Cb40d8665360ba10E59471Af06150A50922`](https://robin.etherscan.io/address/0x107a7Cb40d8665360ba10E59471Af06150A50922) |
| USDG / META | v4 | 3000 | 60 | `0x5875d407a42965b0e768c8925cea290e06fa50603ef34fc99eb92a1050e6ae36` |
| META / METAon | v4 StablePair | 8388608 | 1 | `0xf3f6a9d8b0f3caadb5bcc5b81ea798900fc9337e197246c2a033100aa35822be` |
| USDG / GOOGL | v3 | 500 | — | [`0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7`](https://robin.etherscan.io/address/0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7) |
| USDG / GOOGL | v3 | 3000 | — | [`0x553e9a453425CD9B90919F317061FbC3794CC57a`](https://robin.etherscan.io/address/0x553e9a453425CD9B90919F317061FbC3794CC57a) |
| USDG / GOOGL | v4 | 3000 | 60 | `0xd4ecb79fdc521d7725d22b33ed43cb4e47aa96bfad76aa29577e3151f723ac5e` |
| GOOGL / GOOGLon | v4 StablePair | 8388608 | 1 | `0x8e3d223e7f1a5c92f7bd21caf8accc55c0010dc0b70b8afda6d90976c56c666b` |
| USDG / MSTR | v3 | 10000 | — | [`0x17578C0e0D15da44f31677263114F71aE76653EA`](https://robin.etherscan.io/address/0x17578C0e0D15da44f31677263114F71aE76653EA) |
| MSTR / MSTRon | v4 StablePair | 8388608 | 1 | `0xa15bb71d9e49fc4368034c9633a3a076dcc5bbc7645968fd5850e2f4390ad0ba` |
| USDG / CRCL | v3 | 3000 | — | [`0x654E4143e82a5824445Ade0824351C2A9ACD95a8`](https://robin.etherscan.io/address/0x654E4143e82a5824445Ade0824351C2A9ACD95a8) |
| CRCL / CRCLon | v4 StablePair | 8388608 | 1 | `0xf5d814e2f031f9fe2d75a954c9287c210cceda47aa018cab717fa4852052cd65` |
| USDG / SPCX | v3 | 500 | — | [`0xc61284332117c3FB23A2A56cceFFD07F7aF60029`](https://robin.etherscan.io/address/0xc61284332117c3FB23A2A56cceFFD07F7aF60029) |
| USDG / SPCX | v3 | 3000 | — | [`0xEb07d9587eFD1778dFb9c385Ec43EF6d5F9fE401`](https://robin.etherscan.io/address/0xEb07d9587eFD1778dFb9c385Ec43EF6d5F9fE401) |
| USDG / SPCX | v4 | 3000 | 60 | `0x8567e70dbf639a618ba5eaf9402743452b93ca45c9bf8b97462407f07d7b7448` |
| USDG / SPCX | v4 | 10000 | 200 | `0xcb6ffbcc84359535c2cc0a5688c0a76520ea6e0a4820fddd3ac8d7880e576370` |
| SPCX / SPCXon | v4 StablePair | 8388608 | 1 | `0x4f54c74021e4139bbc4c7bc924346c921975136ea120cf118a93c43b50bdbd3c` |
| USDG / GME | v3 | 500 | — | [`0xE2b46c905E12Ab8E2f864e4821a4325884C1B126`](https://robin.etherscan.io/address/0xE2b46c905E12Ab8E2f864e4821a4325884C1B126) |
| USDG / GME | v3 | 3000 | — | [`0x0A0675689C2Ad2a3aDe86539BCbD27B6c0764e9d`](https://robin.etherscan.io/address/0x0A0675689C2Ad2a3aDe86539BCbD27B6c0764e9d) |
| USDG / GME | v3 | 10000 | — | [`0xE9713f453aDB9245B19559790c96F470a18F2fDF`](https://robin.etherscan.io/address/0xE9713f453aDB9245B19559790c96F470a18F2fDF) |
| USDG / GME | v4 | 10000 | 200 | `0x3d436b4fdc532c61a0bf15d6cae80a66eb8f28ee9daec34dbec4b5bc9964063b` |
| GME / GMEon | v4 StablePair | 8388608 | 1 | `0x65912fd5f40c3a4cabdc8690379e1233682cc1e1643feade90190366ca644af6` |
| USDG / AMZN | v3 | 3000 | — | [`0x8AC92DA74AB5F3b1d024Dc1943Ad7e15Dc4179Ef`](https://robin.etherscan.io/address/0x8AC92DA74AB5F3b1d024Dc1943Ad7e15Dc4179Ef) |
| USDG / AMZN | v4 | 3000 | 60 | `0xd32646872e6712af8cf778e34b6bbef1d2ae0bddd83764e1b07333518ad59333` |
| USDG / MSFT | v3 | 3000 | — | [`0xeb60bCD1D920ad6E102690CCFC6fB488899E1510`](https://robin.etherscan.io/address/0xeb60bCD1D920ad6E102690CCFC6fB488899E1510) |
| USDG / MSFT | v4 | 3000 | 60 | `0x9194a557b6a6bb2236b49ea7e2bbccec5d3eeb705aef00903be4b3de1d949579` |
| USDG / COIN | v3 | 500 | — | [`0x3a6eC0aa6C702323414d449B5F60f4B742A82dED`](https://robin.etherscan.io/address/0x3a6eC0aa6C702323414d449B5F60f4B742A82dED) |
| USDG / COIN | v4 | 10000 | 200 | `0x007a13fa152f6dc383cad20a8eaab4e1e2538b606936eae2a424f8aa47d6db31` |
| USDG / PLTR | v3 | 500 | — | [`0x703Cf594874608f226E5528fA8A4194E7b61Bd40`](https://robin.etherscan.io/address/0x703Cf594874608f226E5528fA8A4194E7b61Bd40) |
| USDG / PLTR | v3 | 3000 | — | [`0x851680416A4f4E1c463d45171d61ACDdBc8554c0`](https://robin.etherscan.io/address/0x851680416A4f4E1c463d45171d61ACDdBc8554c0) |
| USDG / PLTR | v4 | 10000 | 200 | `0xee430ee1003e1985e1828a01b9a20dad67ad4302994fe2abb4a173de4ac54623` |

v4 pool IDs identify pools inside the [`0x8366a39CC670B4001A1121B8F6A443A643e40951`](https://robin.etherscan.io/address/0x8366a39CC670B4001A1121B8F6A443A643e40951) PoolManager. The raw fee field 8388608 indicates dynamic fees. The zero address denotes no hook. Router recipient placeholders are omitted.

## Ondo oracle inputs for Robinhood Chain listings

| Token | BNB Smart Chain | Ethereum cross-check |
| --- | --- | --- |
| AAPLon | [`0x390a684EF9cADE28A7AD0DFa61AB1Eb3842618c4`](https://bscscan.com/address/0x390a684EF9cADE28A7AD0DFa61AB1Eb3842618c4) | — |
| NVDAon | [`0xA9eE28C80f960B889dFbd1902055218cBa016F75`](https://bscscan.com/address/0xA9eE28C80f960B889dFbd1902055218cBa016F75) | — |
| TSLAon | [`0x2494b603319d4D9F9715c9f4496d9E0364B59d93`](https://bscscan.com/address/0x2494b603319d4D9F9715c9f4496d9E0364B59d93) | [`0xf6b1117ec07684D3958caD8BEb1b302bfD21103f`](https://etherscan.io/address/0xf6b1117ec07684D3958caD8BEb1b302bfD21103f) |
| SPYon | [`0x6a708EAD771238919D85930b5a0f10454E1C331a`](https://bscscan.com/address/0x6a708EAD771238919D85930b5a0f10454E1C331a) | [`0xFeDC5f4a6c38211c1338aa411018DFAf26612c08`](https://etherscan.io/address/0xFeDC5f4a6c38211c1338aa411018DFAf26612c08) |
| QQQon | [`0x0cdE6936d305d5B34667fC46425E852efd73559a`](https://bscscan.com/address/0x0cdE6936d305d5B34667fC46425E852efd73559a) | [`0x0e397938C1Aa0680954093495B70A9F5e2249aBa`](https://etherscan.io/address/0x0e397938C1Aa0680954093495B70A9F5e2249aBa) |
| METAon | [`0xD7dF5863A3e742F0c767768cDfcb63f09E0422f6`](https://bscscan.com/address/0xD7dF5863A3e742F0c767768cDfcb63f09E0422f6) | — |
| GOOGLon | [`0x091FC7778e6932d4009B087B191D1EE3bac5729A`](https://bscscan.com/address/0x091FC7778e6932d4009B087B191D1EE3bac5729A) | — |
| MSTRon | [`0x7313EA16493b2f55054Df0131A3A14B043ec8992`](https://bscscan.com/address/0x7313EA16493b2f55054Df0131A3A14B043ec8992) | [`0xCabD955322dfbf94C084929ac5E9Eca3fEB5556F`](https://etherscan.io/address/0xCabD955322dfbf94C084929ac5E9Eca3fEB5556F) |
| CRCLon | [`0x992879Cd8ce0c312d98648875B5A8D6D042cbF34`](https://bscscan.com/address/0x992879Cd8ce0c312d98648875B5A8D6D042cbF34) | — |
| SPCXon | [`0xd0a58BC9D88D3FF48C0294Cb7e45937d0E41A928`](https://bscscan.com/address/0xd0a58BC9D88D3FF48C0294Cb7e45937d0E41A928) | — |
| GMEon | [`0xdABb9afF4cf02f26D2014e4cA9f94aC6fe6572a3`](https://bscscan.com/address/0xdABb9afF4cf02f26D2014e4cA9f94aC6fe6572a3) | — |

## Comparison pins

| Underlying | Solana xStocks | Ethereum xStocks | BNB xStocks | Solana Ondo | Ethereum Ondo | BNB Ondo and oracle input |
| --- | --- | --- | --- | --- | --- | --- |
| AAPL | [`XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp`](https://explorer.solana.com/address/XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp) | [`0x9d275685dC284C8eB1C79f6ABA7a63Dc75ec890a`](https://etherscan.io/address/0x9d275685dC284C8eB1C79f6ABA7a63Dc75ec890a) | [`0x9d275685dC284C8eB1C79f6ABA7a63Dc75ec890a`](https://bscscan.com/address/0x9d275685dC284C8eB1C79f6ABA7a63Dc75ec890a) | [`123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo`](https://explorer.solana.com/address/123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo) | [`0x14c3abF95Cb9C93a8b82C1CdCB76D72Cb87b2d4c`](https://etherscan.io/address/0x14c3abF95Cb9C93a8b82C1CdCB76D72Cb87b2d4c) | [`0x390a684EF9cADE28A7AD0DFa61AB1Eb3842618c4`](https://bscscan.com/address/0x390a684EF9cADE28A7AD0DFa61AB1Eb3842618c4) |
| NVDA | [`Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh`](https://explorer.solana.com/address/Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh) | [`0xc845b2894dBddd03858fd2D643B4eF725fE0849d`](https://etherscan.io/address/0xc845b2894dBddd03858fd2D643B4eF725fE0849d) | [`0xc845b2894dBddd03858fd2D643B4eF725fE0849d`](https://bscscan.com/address/0xc845b2894dBddd03858fd2D643B4eF725fE0849d) | [`gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo`](https://explorer.solana.com/address/gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo) | [`0x2D1F7226Bd1F780AF6B9A49DCC0aE00E8Df4bDEE`](https://etherscan.io/address/0x2D1F7226Bd1F780AF6B9A49DCC0aE00E8Df4bDEE) | [`0xA9eE28C80f960B889dFbd1902055218cBa016F75`](https://bscscan.com/address/0xA9eE28C80f960B889dFbd1902055218cBa016F75) |
| TSLA | [`XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB`](https://explorer.solana.com/address/XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB) | [`0x8aD3c73F833d3F9A523aB01476625F269aEB7Cf0`](https://etherscan.io/address/0x8aD3c73F833d3F9A523aB01476625F269aEB7Cf0) | [`0x8aD3c73F833d3F9A523aB01476625F269aEB7Cf0`](https://bscscan.com/address/0x8aD3c73F833d3F9A523aB01476625F269aEB7Cf0) | [`KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo`](https://explorer.solana.com/address/KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo) | [`0xf6b1117ec07684D3958caD8BEb1b302bfD21103f`](https://etherscan.io/address/0xf6b1117ec07684D3958caD8BEb1b302bfD21103f) | [`0x2494b603319d4D9F9715c9f4496d9E0364B59d93`](https://bscscan.com/address/0x2494b603319d4D9F9715c9f4496d9E0364B59d93) |
| SPY | [`XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W`](https://explorer.solana.com/address/XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W) | [`0x90A2a4c76b5D8c0bc892A69EA28Aa775a8f2dD48`](https://etherscan.io/address/0x90A2a4c76b5D8c0bc892A69EA28Aa775a8f2dD48) | [`0x90A2a4c76b5D8c0bc892A69EA28Aa775a8f2dD48`](https://bscscan.com/address/0x90A2a4c76b5D8c0bc892A69EA28Aa775a8f2dD48) | [`k18WJUULWheRkSpSquYGdNNmtuE2Vbw1hpuUi92ondo`](https://explorer.solana.com/address/k18WJUULWheRkSpSquYGdNNmtuE2Vbw1hpuUi92ondo) | [`0xFeDC5f4a6c38211c1338aa411018DFAf26612c08`](https://etherscan.io/address/0xFeDC5f4a6c38211c1338aa411018DFAf26612c08) | [`0x6a708EAD771238919D85930b5a0f10454E1C331a`](https://bscscan.com/address/0x6a708EAD771238919D85930b5a0f10454E1C331a) |
| QQQ | [`Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ`](https://explorer.solana.com/address/Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ) | [`0xa753A7395cAe905Cd615Da0B82A53E0560f250af`](https://etherscan.io/address/0xa753A7395cAe905Cd615Da0B82A53E0560f250af) | [`0xa753A7395cAe905Cd615Da0B82A53E0560f250af`](https://bscscan.com/address/0xa753A7395cAe905Cd615Da0B82A53E0560f250af) | [`HrYNm6jTQ71LoFphjVKBTdAE4uja7WsmLG8VxB8ondo`](https://explorer.solana.com/address/HrYNm6jTQ71LoFphjVKBTdAE4uja7WsmLG8VxB8ondo) | [`0x0e397938C1Aa0680954093495B70A9F5e2249aBa`](https://etherscan.io/address/0x0e397938C1Aa0680954093495B70A9F5e2249aBa) | [`0x0cdE6936d305d5B34667fC46425E852efd73559a`](https://bscscan.com/address/0x0cdE6936d305d5B34667fC46425E852efd73559a) |
| META | [`Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu`](https://explorer.solana.com/address/Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu) | [`0x96702be57Cd9777f835117a809C7124fe4ec989A`](https://etherscan.io/address/0x96702be57Cd9777f835117a809C7124fe4ec989A) | [`0x96702be57Cd9777f835117a809C7124fe4ec989A`](https://bscscan.com/address/0x96702be57Cd9777f835117a809C7124fe4ec989A) | [`fDxs5y12E7x7jBwCKBXGqt71uJmCWsAQ3Srkte6ondo`](https://explorer.solana.com/address/fDxs5y12E7x7jBwCKBXGqt71uJmCWsAQ3Srkte6ondo) | [`0x59644165402b611b350645555B50Afb581C71EB2`](https://etherscan.io/address/0x59644165402b611b350645555B50Afb581C71EB2) | [`0xD7dF5863A3e742F0c767768cDfcb63f09E0422f6`](https://bscscan.com/address/0xD7dF5863A3e742F0c767768cDfcb63f09E0422f6) |
| GOOGL | [`XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN`](https://explorer.solana.com/address/XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN) | [`0xe92f673Ca36C5E2Efd2DE7628f815f84807e803F`](https://etherscan.io/address/0xe92f673Ca36C5E2Efd2DE7628f815f84807e803F) | [`0xe92f673Ca36C5E2Efd2DE7628f815f84807e803F`](https://bscscan.com/address/0xe92f673Ca36C5E2Efd2DE7628f815f84807e803F) | [`bbahNA5vT9WJeYft8tALrH1LXWffjwqVoUbqYa1ondo`](https://explorer.solana.com/address/bbahNA5vT9WJeYft8tALrH1LXWffjwqVoUbqYa1ondo) | [`0xbA47214eDd2bb43099611b208f75E4b42FDcfEDc`](https://etherscan.io/address/0xbA47214eDd2bb43099611b208f75E4b42FDcfEDc) | [`0x091FC7778e6932d4009B087B191D1EE3bac5729A`](https://bscscan.com/address/0x091FC7778e6932d4009B087B191D1EE3bac5729A) |
| MSTR | [`XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ`](https://explorer.solana.com/address/XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ) | [`0xAE2f842EF90C0d5213259Ab82639D5BBF649b08E`](https://etherscan.io/address/0xAE2f842EF90C0d5213259Ab82639D5BBF649b08E) | [`0xAE2f842EF90C0d5213259Ab82639D5BBF649b08E`](https://bscscan.com/address/0xAE2f842EF90C0d5213259Ab82639D5BBF649b08E) | [`FSz4ouiqXpHuGPcpacZfTzbMjScoj5FfzHkiyu2ondo`](https://explorer.solana.com/address/FSz4ouiqXpHuGPcpacZfTzbMjScoj5FfzHkiyu2ondo) | [`0xCabD955322dfbf94C084929ac5E9Eca3fEB5556F`](https://etherscan.io/address/0xCabD955322dfbf94C084929ac5E9Eca3fEB5556F) | [`0x7313EA16493b2f55054Df0131A3A14B043ec8992`](https://bscscan.com/address/0x7313EA16493b2f55054Df0131A3A14B043ec8992) |
| CRCL | [`XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1`](https://explorer.solana.com/address/XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1) | [`0xfEbDEd1B0986a8ee107f5AB1a1c5a813491DeCEB`](https://etherscan.io/address/0xfEbDEd1B0986a8ee107f5AB1a1c5a813491DeCEB) | [`0xfEbDEd1B0986a8ee107f5AB1a1c5a813491DeCEB`](https://bscscan.com/address/0xfEbDEd1B0986a8ee107f5AB1a1c5a813491DeCEB) | [`6xHEyem9hmkGtVq6XGCiQUGpPsHBaoYuYdFNZa5ondo`](https://explorer.solana.com/address/6xHEyem9hmkGtVq6XGCiQUGpPsHBaoYuYdFNZa5ondo) | [`0x3632DEa96A953C11dac2f00b4A05a32CD1063fAE`](https://etherscan.io/address/0x3632DEa96A953C11dac2f00b4A05a32CD1063fAE) | [`0x992879Cd8ce0c312d98648875B5A8D6D042cbF34`](https://bscscan.com/address/0x992879Cd8ce0c312d98648875B5A8D6D042cbF34) |
| SPCX | [`Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8`](https://explorer.solana.com/address/Xs3oZwbHvqis4NYcf4YKWmEia2eC84wSiVrcYcTqpH8) | [`0x68fa48B1C2FE52b3D776E1953e0E782b5044Ce28`](https://etherscan.io/address/0x68fa48B1C2FE52b3D776E1953e0E782b5044Ce28) | [`0x68fa48B1C2FE52b3D776E1953e0E782b5044Ce28`](https://bscscan.com/address/0x68fa48B1C2FE52b3D776E1953e0E782b5044Ce28) | [`wzAyQTorWyoVXuJKj2x8EqKEGJpS13z6EWE9z5Aondo`](https://explorer.solana.com/address/wzAyQTorWyoVXuJKj2x8EqKEGJpS13z6EWE9z5Aondo) | [`0xc9eef266834730340A55B6CC24621B31BAF55581`](https://etherscan.io/address/0xc9eef266834730340A55B6CC24621B31BAF55581) | [`0xd0a58BC9D88D3FF48C0294Cb7e45937d0E41A928`](https://bscscan.com/address/0xd0a58BC9D88D3FF48C0294Cb7e45937d0E41A928) |
| GME | [`Xsf9mBktVB9BSU5kf4nHxPq5hCBJ2j2ui3ecFGxPRGc`](https://explorer.solana.com/address/Xsf9mBktVB9BSU5kf4nHxPq5hCBJ2j2ui3ecFGxPRGc) | [`0xE5f6d3b2405ABdfE6F660e63202B25D23763160d`](https://etherscan.io/address/0xE5f6d3b2405ABdfE6F660e63202B25D23763160d) | [`0xE5f6d3b2405ABdfE6F660e63202B25D23763160d`](https://bscscan.com/address/0xE5f6d3b2405ABdfE6F660e63202B25D23763160d) | [`aznKt8v32CwYMEcTcB4bGTv8DXWStCpHrcCtyy7ondo`](https://explorer.solana.com/address/aznKt8v32CwYMEcTcB4bGTv8DXWStCpHrcCtyy7ondo) | [`0x71d24Baeb0A033ec5F90FF65C4210545AF378D97`](https://etherscan.io/address/0x71d24Baeb0A033ec5F90FF65C4210545AF378D97) | [`0xdABb9afF4cf02f26D2014e4cA9f94aC6fe6572a3`](https://bscscan.com/address/0xdABb9afF4cf02f26D2014e4cA9f94aC6fe6572a3) |
| AMZN | [`Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg`](https://explorer.solana.com/address/Xs3eBt7uRfJX8QUs4suhyU8p2M6DoUDrJyWBa8LLZsg) | [`0x3557Ba345B01EFa20A1bdDC61F573BFD87195081`](https://etherscan.io/address/0x3557Ba345B01EFa20A1bdDC61F573BFD87195081) | [`0x3557Ba345B01EFa20A1bdDC61F573BFD87195081`](https://bscscan.com/address/0x3557Ba345B01EFa20A1bdDC61F573BFD87195081) | [`14Tqdo8V1FhzKsE3W2pFsZCzYPQxxupXRcqw9jv6ondo`](https://explorer.solana.com/address/14Tqdo8V1FhzKsE3W2pFsZCzYPQxxupXRcqw9jv6ondo) | [`0xbb8774FB97436d23d74C1b882E8E9A69322cFD31`](https://etherscan.io/address/0xbb8774FB97436d23d74C1b882E8E9A69322cFD31) | [`0x4553cFe1C09f37f38b12dC509F676964e392F8Fc`](https://bscscan.com/address/0x4553cFe1C09f37f38b12dC509F676964e392F8Fc) |
| MSFT | [`XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX`](https://explorer.solana.com/address/XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX) | [`0x5621737f42dAE558b81269FcB9E9E70c19Aa6b35`](https://etherscan.io/address/0x5621737f42dAE558b81269FcB9E9E70c19Aa6b35) | [`0x5621737f42dAE558b81269FcB9E9E70c19Aa6b35`](https://bscscan.com/address/0x5621737f42dAE558b81269FcB9E9E70c19Aa6b35) | [`FRmH6iRkMr33DLG6zVLR7EM4LojBFAuq6NtFzG6ondo`](https://explorer.solana.com/address/FRmH6iRkMr33DLG6zVLR7EM4LojBFAuq6NtFzG6ondo) | [`0xB812837b81a3a6b81d7CD74CfB19A7f2784555E5`](https://etherscan.io/address/0xB812837b81a3a6b81d7CD74CfB19A7f2784555E5) | [`0x6Bfe75D1ad432050eA973C3A3DcD88F02e2444C3`](https://bscscan.com/address/0x6Bfe75D1ad432050eA973C3A3DcD88F02e2444C3) |
| COIN | [`Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu`](https://explorer.solana.com/address/Xs7ZdzSHLU9ftNJsii5fCeJhoRWSC32SQGzGQtePxNu) | [`0x364f210f430eC2448Fc68A49203040F6124096F0`](https://etherscan.io/address/0x364f210f430eC2448Fc68A49203040F6124096F0) | [`0x364f210f430eC2448Fc68A49203040F6124096F0`](https://bscscan.com/address/0x364f210f430eC2448Fc68A49203040F6124096F0) | — | — | — |
| PLTR | [`XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4`](https://explorer.solana.com/address/XsoBhf2ufR8fTyNSjqfU71DYGaE6Z3SUGAidpzriAA4) | [`0x6d482CeC5f9dd1f05CCee9Fd3ff79B246170F8e2`](https://etherscan.io/address/0x6d482CeC5f9dd1f05CCee9Fd3ff79B246170F8e2) | [`0x6d482CeC5f9dd1f05CCee9Fd3ff79B246170F8e2`](https://bscscan.com/address/0x6d482CeC5f9dd1f05CCee9Fd3ff79B246170F8e2) | [`HfsnTS5qtdStwec9DfBrunRqnAMYMMz1kjv9Hu9ondo`](https://explorer.solana.com/address/HfsnTS5qtdStwec9DfBrunRqnAMYMMz1kjv9Hu9ondo) | [`0x0c666485b02F7A87d21AdD7AEb9F5e64975AA490`](https://etherscan.io/address/0x0c666485b02F7A87d21AdD7AEb9F5e64975AA490) | [`0x9351AbD19f42101dD36025E495B98E910b255d78`](https://bscscan.com/address/0x9351AbD19f42101dD36025E495B98E910b255d78) |

Sources include [protocol constants](../src/config/constants.ts), [proxy pins](../src/chain/canonical.ts), [gas feed](../src/marks/chainlink.ts), [market pins](../src/markets/pins.json) and [comparison assets](../src/markets/compare.ts). A dash means no entry is configured.
