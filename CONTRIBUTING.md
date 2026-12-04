# Contributing to SlaGuard

Thank you for your interest in contributing to **SlaGuard** — the SLA Collateral & Automated Oracle-Attested Rebate Protocol on Stellar / Soroban.

## Ways to Contribute

- **Bug reports**: File an issue using the [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.yml).
- **Feature requests**: Propose enhancements or work toward [Roadmap](README.md#roadmap) Phases 2–4 using the [Feature Request template](.github/ISSUE_TEMPLATE/feature_request.yml).
- **Pull requests**: Fix bugs, improve tests or documentation, or implement new features.
- **Security disclosures**: Please do **not** open public issues for security vulnerabilities. Follow [SECURITY.md](SECURITY.md).

## Prerequisites

- **Node.js**: `>= 22.0.0` (Node `24` is pinned in [`.nvmrc`](.nvmrc) and used in CI)
- **pnpm**: `12.x` (managed via `corepack enable`)
- **Rust**: `stable` toolchain with the Soroban WASM target:
  ```bash
  rustup target add wasm32v1-none
  ```
- **Optional**: [Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/cli/install-cli) (for deploying/invoking contracts on Testnet) and Docker / Docker Compose (for containerized API + Web).

## Repository Layout

| Path | Description |
| :--- | :--- |
| [`contracts/oracle-registry`](contracts/oracle-registry) | Soroban smart contract managing registered telemetry oracles, pubkey rotation, and active status |
| [`contracts/sla-vault`](contracts/sla-vault) | Soroban smart contract holding USDC/SAC collateral, verifying 80-byte Ed25519 breach attestations, and disbursing rebates |
| [`packages/sdk`](packages/sdk) | `@slaguard/sdk` — canonical 80-byte Ed25519 attestation codec, pro-rata rebate math, and Soroban transaction builders |
| [`apps/api`](apps/api) | `@slaguard/api` — Fastify telemetry gateway, `/api/tx/*` unsigned XDR builders, relayer, and Soroban XDR event indexer (SQLite) |
| [`apps/web`](apps/web) | `@slaguard/web` — React 19 + Vite + Tailwind CSS dashboard with Freighter wallet signing |
| [`scripts`](scripts) | Deployment and operational scripts (`deploy-testnet.sh`) |

## Local Development Setup

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/ogaziedaniel80-droid/SlaGuard.git
   cd SlaGuard
   ```

2. Copy the example environment file for local overrides:
   ```bash
   cp .env.example .env
   ```

3. Install workspace dependencies and build the shared SDK:
   ```bash
   pnpm install
   pnpm --filter @slaguard/sdk build
   ```

4. Run the API and Web dashboard in separate terminals:
   ```bash
   # Terminal 1 — Fastify API & Soroban XDR Event Indexer (http://localhost:4020)
   pnpm dev:api

   # Terminal 2 — React Dashboard (http://localhost:5173)
   pnpm dev:web
   ```

## Testing & Verification

Run the full workspace verification suite before opening a pull request:

```bash
pnpm verify
```

`pnpm verify` builds `@slaguard/sdk`, typechecks all TypeScript packages, runs all Vitest suites (`@slaguard/sdk` and `@slaguard/api`), builds all TypeScript packages, and runs `cargo test` for both Soroban contracts.

Individual commands:

```bash
# Rust / Soroban contracts
cargo test
SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1 cargo build --release --target wasm32v1-none

# TypeScript workspace
pnpm --filter @slaguard/sdk build
pnpm -r typecheck
pnpm -r test
pnpm -r build
```

## Coding Standards & Conventions

### Commit Messages
Follow [Conventional Commits](https://www.conventionalcommits.org/) with a scope matching the affected area, consistent with this repository's history:
- `feat(contracts): ...`
- `fix(api): ...`
- `feat(web): ...`
- `test(sdk): ...`
- `docs: ...`
- `chore(ops): ...`

### Rust (`contracts/*`)
- Format code with `pnpm contracts:fmt` (`cargo fmt --all`) and check for lints with `pnpm contracts:clippy`.
- Keep contract unit tests in `contracts/*/src/test.rs` passing.

### TypeScript (`packages/*`, `apps/*`)
- Strict TypeScript settings are inherited from [`tsconfig.base.json`](tsconfig.base.json).
- Ensure `pnpm -r typecheck` and `pnpm -r test` pass without errors.

### Cross-Language Parity (Critical)
Any change to the canonical **80-byte `BreachAttestation` binary layout** or **pro-rata rebate math** **must** update both implementations together with matching test vectors:
- Rust: [`contracts/sla-vault/src/attestation.rs`](contracts/sla-vault/src/attestation.rs)
- TypeScript: [`packages/sdk/src/attestation.ts`](packages/sdk/src/attestation.ts)

## Pull Request Workflow

1. Create a feature branch from `main` (e.g. `feat/multi-oracle-quorum` or `fix/indexer-cursor`).
2. Make focused changes and add/update tests covering your behavior.
3. Run `pnpm verify` (and the WASM release build if you modified `contracts/`).
4. Open a pull request against `main` and fill out the [Pull Request Template](.github/PULL_REQUEST_TEMPLATE.md).
5. Address review feedback and ensure all GitHub Actions CI checks pass.
