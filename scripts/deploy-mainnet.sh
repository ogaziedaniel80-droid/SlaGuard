#!/usr/bin/env bash
set -euo pipefail

# SlaGuard Stellar Mainnet Deployment Script (Circle USDC SAC)
# Usage:
#   ADMIN_KEY=mainnet-admin TREASURY_ADDR=G... MIN_ORACLE_STAKE=1000000000 ./scripts/deploy-mainnet.sh

NETWORK="${STELLAR_NETWORK:-mainnet}"
ADMIN_KEY="${ADMIN_KEY:?Set ADMIN_KEY (stellar CLI identity for multisig/admin)}"
TREASURY_ADDR="${TREASURY_ADDR:?Set TREASURY_ADDR (G... treasury address)}"
# Circle USDC SAC on Stellar Mainnet
USDC_SAC="${USDC_SAC:-CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75}"
FEE_BPS="${FEE_BPS:-100}" # 1.00%
MIN_ORACLE_STAKE="${MIN_ORACLE_STAKE:-1000000000}" # 100 USDC (7 decimals)
DOMAIN_ID_HEX="${DOMAIN_ID_HEX:-534c4147554152445f5354454c4c41525f4d41494e4e45545f56315f30303031}"

echo "==> Building release WASMs..."
SOROBAN_SDK_BUILD_SYSTEM_SUPPORTS_SPEC_SHAKING_V2=1 cargo build --release --target wasm32v1-none

ADMIN_ADDR="$(stellar keys address "$ADMIN_KEY")"

echo "==> Deploying oracle-registry to $NETWORK..."
REGISTRY_ID="$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/oracle_registry.wasm \
  --source "$ADMIN_KEY" \
  --network "$NETWORK")"
echo "    oracle-registry: $REGISTRY_ID"

echo "==> Initializing oracle-registry & configuring USDC staking..."
stellar contract invoke --id "$REGISTRY_ID" --source "$ADMIN_KEY" --network "$NETWORK" -- \
  initialize --admin "$ADMIN_ADDR"
stellar contract invoke --id "$REGISTRY_ID" --source "$ADMIN_KEY" --network "$NETWORK" -- \
  configure_staking --token "$USDC_SAC" --min_stake "$MIN_ORACLE_STAKE"

echo "==> Deploying sla-vault to $NETWORK..."
VAULT_ID="$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/sla_vault.wasm \
  --source "$ADMIN_KEY" \
  --network "$NETWORK")"
echo "    sla-vault: $VAULT_ID"

echo "==> Initializing sla-vault with Circle USDC SAC ($USDC_SAC)..."
stellar contract invoke --id "$VAULT_ID" --source "$ADMIN_KEY" --network "$NETWORK" -- \
  initialize \
  --admin "$ADMIN_ADDR" \
  --token "$USDC_SAC" \
  --treasury "$TREASURY_ADDR" \
  --oracle_registry "$REGISTRY_ID" \
  --fee_bps "$FEE_BPS" \
  --domain_id "$DOMAIN_ID_HEX"

echo "==> Authorizing sla-vault as oracle slasher..."
stellar contract invoke --id "$REGISTRY_ID" --source "$ADMIN_KEY" --network "$NETWORK" -- \
  set_authorized_slasher --slasher "$VAULT_ID" --authorized true

echo ""
echo "Mainnet deployment complete:"
echo "  ORACLE_REGISTRY_CONTRACT_ID=$REGISTRY_ID"
echo "  SLA_VAULT_CONTRACT_ID=$VAULT_ID"
echo "  USDC_SAC=$USDC_SAC"
echo "  DOMAIN_ID=$DOMAIN_ID_HEX"
