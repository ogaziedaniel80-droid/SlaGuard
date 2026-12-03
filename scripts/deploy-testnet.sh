#!/usr/bin/env bash
set -euo pipefail

NETWORK="${STELLAR_NETWORK:-testnet}"
SOURCE_ACCOUNT="${STELLAR_SOURCE_ACCOUNT:-alice}"
TOKEN_ID="${USDC_TOKEN_ID:-}"
TREASURY="${SLAGUARD_TREASURY:-}"
FEE_BPS="${SLAGUARD_FEE_BPS:-100}"
DOMAIN_ID="${SLAGUARD_DOMAIN_ID:-534c4147554152445f5354454c4c41525f544553544e45545f56315f30303031}"

echo "==> Funding $SOURCE_ACCOUNT on $NETWORK (if needed)..."
stellar keys fund "$SOURCE_ACCOUNT" --network "$NETWORK" >/dev/null 2>&1 || true

if [[ -z "$TOKEN_ID" ]]; then
  echo "⚠️  USDC_TOKEN_ID is unset; falling back to native XLM SAC."
  echo "   For Testnet USDC, pass USDC_TOKEN_ID=\$(stellar contract id asset --asset USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 --network testnet)"
  TOKEN_ID="$(stellar contract id asset --asset native --network "$NETWORK")"
fi

echo "==> Building Soroban WASM contracts..."
stellar contract build

ADMIN_ADDR="$(stellar keys address "$SOURCE_ACCOUNT")"
if [[ -z "$TREASURY" ]]; then
  TREASURY="$ADMIN_ADDR"
fi

echo "==> Deploying oracle-registry to $NETWORK..."
ORACLE_REGISTRY_ID="$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/oracle_registry.wasm \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK")"

echo "==> Initializing oracle-registry ($ORACLE_REGISTRY_ID)..."
stellar contract invoke \
  --id "$ORACLE_REGISTRY_ID" \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK" \
  -- initialize --admin "$ADMIN_ADDR"

echo "==> Deploying sla-vault to $NETWORK..."
SLA_VAULT_ID="$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/sla_vault.wasm \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK")"

echo "==> Initializing sla-vault ($SLA_VAULT_ID)..."
stellar contract invoke \
  --id "$SLA_VAULT_ID" \
  --source "$SOURCE_ACCOUNT" \
  --network "$NETWORK" \
  -- initialize \
  --admin "$ADMIN_ADDR" \
  --token "$TOKEN_ID" \
  --treasury "$TREASURY" \
  --oracle_registry "$ORACLE_REGISTRY_ID" \
  --fee_bps "$FEE_BPS" \
  --domain_id "$DOMAIN_ID"

echo ""
echo "✅ SlaGuard Testnet Deployment Complete!"
echo "ORACLE_REGISTRY_CONTRACT_ID=$ORACLE_REGISTRY_ID"
echo "SLA_VAULT_CONTRACT_ID=$SLA_VAULT_ID"
echo "TOKEN_CONTRACT_ID=$TOKEN_ID"
echo "DOMAIN_ID=$DOMAIN_ID"
