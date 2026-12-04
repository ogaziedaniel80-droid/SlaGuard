# SlaGuard

**SLA Collateral & Automated Oracle-Attested Rebate Protocol on Stellar / Soroban**

[![CI](https://github.com/ogaziedaniel80-droid/SlaGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/ogaziedaniel80-droid/SlaGuard/actions/workflows/ci.yml)
[![Soroban SDK 28](https://img.shields.io/badge/Soroban%20SDK-28.0.0-f59e0b?style=flat-square)](https://developers.stellar.org/docs/build/smart-contracts)
[![Stellar Testnet](https://img.shields.io/badge/Stellar-Testnet%20Live-10b981?style=flat-square)](https://lab.stellar.org/r/testnet/contract/CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH)
[![Node.js >=22](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?style=flat-square)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=flat-square)](LICENSE)

B2B service-level agreements (freight delivery windows, cold-chain temperature compliance, API/cloud uptime) routinely include penalty clauses that go unenforced because manual claims, invoice disputes, and cross-border wires cost more than the rebate itself.

**SlaGuard** enforces SLAs cryptographically on Stellar: service providers lock USDC collateral in a Soroban `sla-vault`, and verified telemetry oracles sign **80-byte Ed25519 breach attestations** that anyone can submit permissionlessly to calculate and disburse **instant pro-rata USDC rebates** to affected clients.

---

## System Architecture

```mermaid
flowchart LR
    Provider["Service Provider (Cloud / Freight / Cold-Chain)"] -->|"1. create_sla + lock USDC collateral"| SV["Soroban: sla-vault"]
    Oracle["Telemetry / IoT Oracle"] -->|"2. Sign 80B Ed25519 BreachAttestation"| Relayer["SlaGuard API / Permissionless Submitter"]
    Relayer -->|"3. submit_breach_attestation"| SV
    SV -->|"4. Verify Ed25519 + compute pro-rata rebate"| Client["Affected B2B Client"]
    SV -->|"5. release_collateral after end_time + 24h grace"| Provider
    Indexer["Soroban XDR Event Indexer"] -->|"6. Poll getEvents & decode ScVal"| DB[("SQLite (node:sqlite WAL)")]
    Web["React 19 + Tailwind Dashboard"] <-->|"REST /api/*"| Relayer
```

### SLA Agreement State Machine

```mermaid
stateDiagram-v2
    [*] --> Active : create_sla(provider, client, oracle_id, collateral, start, end)
    Active --> Active : top_up_collateral / submit_breach_attestation (monotonic nonce)
    Active --> Cancelled : cancel_sla() before start_time (0 rebated)
    Active --> Settled : release_collateral() after end_time + 24h reporting grace
```

### Contract Capabilities
- **`oracle-registry`**: `initialize`, `register_oracle`, `rotate_pubkey`, `set_oracle_status`, `get_oracle`, `is_active`, `oracle_count`
- **`sla-vault`**:
  - Enforces live `oracle-registry` status and pubkey lookup on `create_sla` and `submit_breach_attestation` (key rotations and deactivations apply immediately).
  - Validates `attested_at <= ledger.timestamp()`, `observed_value` against `metric_type` & `threshold_bps`, and non-exhausted collateral.
  - Supports `cancel_sla` prior to `start_time` and admin controls (`update_config`, `set_admin`, `set_paused`, `upgrade`).

---

## Live Stellar Testnet Deployment

Both contracts are deployed and initialized on **Stellar Testnet**:

| Contract | Testnet Contract ID | Explorer |
| :--- | :--- | :--- |
| **`oracle-registry`** | `CB2IOCTFDJFITIRHLF3NSWLKARDSCMONZ6U6DSFW6JNBC7DFZWIT4L7I` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CB2IOCTFDJFITIRHLF3NSWLKARDSCMONZ6U6DSFW6JNBC7DFZWIT4L7I) |
| **`sla-vault`** | `CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH` | [Stellar Lab](https://lab.stellar.org/r/testnet/contract/CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH) |
| **Token (Native XLM SAC)** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | — |
| **Domain ID (`domain_id`)** | `534c4147554152445f5354454c4c41525f544553544e45545f56315f30303031` | ASCII: `SLAGUARD_STELLAR_TESTNET_V1_0001` |

Verify live on-chain config:
```bash
stellar contract invoke \
  --id CDFLSJKDOFD4UQDGU33TBFKOYXZAUUGIUEZFLEIP7B5XO6YG42S3FJNH \
  --source alice \
  --network testnet \
  -- get_config
```

---

## Canonical 80-Byte Breach Attestation Specification

Both Rust ([attestation.rs](contracts/sla-vault/src/attestation.rs)) and TypeScript ([attestation.ts](packages/sdk/src/attestation.ts)) encode the exact same 80-byte big-endian payload before Ed25519 signing/verification (`env.crypto().ed25519_verify`):

| Byte Offset | Length | Type | Field | Description |
| :--- | :--- | :--- | :--- | :--- |
| `0..8` | 8 bytes | ASCII | `magic` | `"SLAGRD01"` |
| `8..40` | 32 bytes | `BytesN<32>` | `domain_id` | Network + `sla-vault` domain separator |
| `40..48` | 8 bytes | `u64` BE | `sla_id` | Target SLA agreement ID |
| `48..52` | 4 bytes | `u32` BE | `breach_units` | Number of SLA breach intervals/units |
| `52..60` | 8 bytes | `i64` BE | `observed_value` | Measured telemetry metric (e.g. `9850` = 98.50% uptime, `1200` = 12.00°C) |
| `60..68` | 8 bytes | `u64` BE | `nonce` | Strictly monotonic sequence number (`nonce > sla.last_nonce`) |
| `68..76` | 8 bytes | `u64` BE | `attested_at` | Unix timestamp within `[start_time, end_time + 86400]` |
| `76..80` | 4 bytes | `[u8; 4]` | `reserved` | Zero padding |

### Pro-Rata Rebate Formula
```text
raw_rebate = collateral * breach_units * rebate_bps_per_unit / 10_000
rebate     = min(raw_rebate, collateral - rebated)
fee        = rebate * fee_bps / 10_000
payout     = rebate - fee
```

---

## Quickstart (Local Development)

### 1. Test & Build Soroban Contracts
```bash
cargo test
SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1 cargo build --release --target wasm32v1-none
```

### 2. Install, Test & Build TypeScript Workspace
```bash
pnpm install
pnpm --filter @slaguard/sdk build
pnpm -r test
pnpm -r build
```

### 3. Run API & Web Dashboard
```bash
# Terminal 1 — Telemetry Gateway & XDR Indexer (http://localhost:4020)
pnpm dev:api

# Terminal 2 — React Dashboard (http://localhost:5173)
pnpm dev:web
```

### 4. API Endpoints & Environment Variables
- **REST & Sandbox**: `/api/health`, `/api/stats`, `/api/oracles`, `/api/slas`, `/api/slas/:id/{topup,attest,simulate-breach,release,cancel}`, `/api/telemetry/ingest`, `/api/rebates`, `/api/events`
- **Soroban Transaction Builders**: `/api/tx/{create-sla,topup,release,cancel,register-oracle,submit-breach}` (returns unsigned XDR for Freighter signing) and `/api/tx/submit` (broadcasts signed XDR & triggers indexer poll).
- **Environment**: Copy `.env.example` to `.env` for local overrides. Key variables include `RELAYER_SECRET_KEY`, `ORACLE_PRIVATE_KEY`, `API_KEY`, `CORS_ORIGIN`, `SEED_DEMO`, `ENABLE_DEMO_ENDPOINTS`, and `INDEXER_START_LEDGER`.

### 5. Docker Compose (Production)
```bash
docker compose up --build -d
```

---

## Roadmap

### Phase 1 — Core Protocol & Testnet MVP (Completed)
- [x] `oracle-registry` & `sla-vault` Soroban smart contracts with cross-contract oracle verification, key rotation, and deactivation
- [x] Canonical 80-byte Ed25519 `BreachAttestation` codec in Rust and TypeScript (`@slaguard/sdk`)
- [x] Soroban RPC event indexer with cursor pagination, deduplication, and SQLite state projection
- [x] Fastify API gateway with `/api/tx/*` unsigned XDR builders, relayer submission, and telemetry ingest worker
- [x] React 19 dashboard with Freighter wallet signing, oracle management, and rebate explorer

### Phase 2 — Multi-Oracle Quorum & Telemetry Adapters
- [ ] M-of-N threshold oracle quorum support in `sla-vault` to eliminate single-oracle trust
- [ ] Native adapters for Prometheus/Datadog (cloud uptime), MQTT/LoRaWAN (cold-chain IoT), and carrier webhooks (freight)
- [ ] Automated dispute / challenge window before high-value rebate disbursement

### Phase 3 — Mainnet USDC Launch & Security Audit
- [ ] External smart contract security audit and formal verification of rebate/collateral invariants
- [ ] Stellar Mainnet deployment with Circle USDC SAC and multisig admin/treasury controls
- [ ] Prometheus metrics, alerting, and horizontal indexer deployment

### Phase 4 — Enterprise Integrations & Governance
- [ ] Multi-asset collateral support (USDC, EURC, tokenized treasuries) and yield-bearing escrow
- [ ] ERP/billing connectors (NetSuite, SAP, Stripe Invoicing) for automated B2B credit-note reconciliation
- [ ] Decentralized oracle staking, slashing, and protocol fee governance

---

## Contributing

Contributions are welcome! Please read the project's contributor documentation before opening an issue or pull request:

- [Contributing Guide](CONTRIBUTING.md) — setup, verification (`pnpm verify`), coding conventions, and Rust/TypeScript parity rules
- [Code of Conduct](CODE_OF_CONDUCT.md) — community standards
- [Security Policy](SECURITY.md) — private vulnerability reporting
- [Changelog](CHANGELOG.md) — release history

---

## License

MIT — see [LICENSE](LICENSE).
