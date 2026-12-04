# Security Policy

## Reporting a Vulnerability

**Please do not open a public GitHub issue for security vulnerabilities.**

If you discover a security issue in SlaGuard, please report it privately via GitHub Security Advisories:

- **Private Vulnerability Reporting**: https://github.com/ogaziedaniel80-droid/SlaGuard/security/advisories/new

Please include as much detail as possible to help us reproduce and triage the issue:
- Affected component(s) and file paths
- Steps to reproduce or proof-of-concept
- Potential impact (e.g., collateral drain, attestation forgery/replay, unauthorized admin action, API auth bypass)
- Suggested remediation (if known)

## Scope

The following components are in scope for security reports:
- **Soroban Smart Contracts**: [`contracts/sla-vault`](contracts/sla-vault) and [`contracts/oracle-registry`](contracts/oracle-registry)
- **Attestation & SDK**: [`packages/sdk`](packages/sdk) (80-byte Ed25519 `BreachAttestation` codec, rebate math, and Soroban builders)
- **API & Indexer**: [`apps/api`](apps/api) (relayer signing/submission, API key authentication, telemetry ingest, and XDR indexer)
- **Web Dashboard**: [`apps/web`](apps/web) (Freighter wallet transaction signing and state handling)

## Project Status

SlaGuard is currently a **Stellar Testnet MVP** (Phase 1). External smart contract security audits and formal verification of rebate/collateral invariants are planned prior to Mainnet launch (Phase 3 of the [Roadmap](README.md#roadmap)).

## Response Timeline

- **Initial acknowledgment**: Within 72 hours of submission
- **Triage & assessment**: Within 7 days, including severity evaluation and remediation plan
- **Disclosure**: Coordinated with the reporter once a fix is verified and released
