# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Contributor readiness documentation (`CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`)
- GitHub issue forms, pull request template, `CODEOWNERS`, and Dependabot configuration
- `.editorconfig`, `.nvmrc`, and root `package.json` verification/lint convenience scripts

## [0.1.0] - 2026-12-03

### Added
- `oracle-registry` and `sla-vault` Soroban smart contracts (Soroban SDK 28.0.0) deployed and initialized on Stellar Testnet
- Canonical 80-byte Ed25519 `BreachAttestation` codec and pro-rata rebate math in Rust and TypeScript (`@slaguard/sdk`)
- Fastify API gateway (`@slaguard/api`) with unsigned XDR transaction builders (`/api/tx/*`), relayer submission, telemetry worker, and Soroban RPC XDR event indexer backed by SQLite
- React 19 + Tailwind CSS dashboard (`@slaguard/web`) with Freighter wallet signing, oracle management, SLA portfolio, and rebate/event explorer
- Docker Compose production setup (`Dockerfile.api`, `Dockerfile.web`, `nginx.conf`) and GitHub Actions CI workflow
