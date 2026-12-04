## Summary & Motivation

<!-- Describe what this PR changes and why. -->

Closes #

## Type of Change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] Feature (non-breaking change that adds functionality)
- [ ] Breaking change (fix or feature that would cause existing functionality to change)
- [ ] Documentation update
- [ ] Refactor / chore / CI / ops

## Affected Areas

- [ ] `contracts/oracle-registry`
- [ ] `contracts/sla-vault`
- [ ] `packages/sdk`
- [ ] `apps/api`
- [ ] `apps/web`
- [ ] `ops` / `docs`

## Verification Checklist

- [ ] `pnpm verify` passes locally (`@slaguard/sdk` build, workspace typecheck, Vitest suites, workspace build, and `cargo test`)
- [ ] If Soroban contracts changed: `SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1 cargo build --release --target wasm32v1-none` succeeds
- [ ] If attestation binary layout or pro-rata rebate math changed: Rust (`contracts/sla-vault/src/attestation.rs`) and TypeScript (`packages/sdk/src/attestation.ts`) remain in sync with matching test vectors
- [ ] Documentation (`README.md`, `CHANGELOG.md`, or `.env.example`) updated if applicable
