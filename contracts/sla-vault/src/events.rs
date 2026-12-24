use crate::types::MetricType;
use soroban_sdk::{contractevent, Address, BytesN, Env, Vec};

#[contractevent(topics = ["sla", "new"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlaCreated {
    #[topic]
    pub sla_id: u64,
    pub provider: Address,
    pub client: Address,
    pub oracle_ids: Vec<u64>,
    pub quorum: u32,
    pub metric_type: MetricType,
    pub threshold_bps: u32,
    pub collateral: i128,
    pub rebate_bps_per_unit: u32,
    pub dispute_window_secs: u64,
    pub start_time: u64,
    pub end_time: u64,
}

#[contractevent(topics = ["sla", "topup"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollateralToppedUp {
    #[topic]
    pub sla_id: u64,
    pub amount: i128,
    pub new_collateral: i128,
}

#[contractevent(topics = ["sla", "rebate"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RebateDisbursed {
    #[topic]
    pub sla_id: u64,
    pub client: Address,
    pub breach_units: u32,
    pub observed_value: i64,
    pub nonce: u64,
    pub payout: i128,
    pub fee: i128,
    pub total_rebated: i128,
}

#[contractevent(topics = ["sla", "release"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CollateralReleased {
    #[topic]
    pub sla_id: u64,
    pub provider: Address,
    pub released_amount: i128,
    pub total_rebated: i128,
}

#[contractevent(topics = ["sla", "cancel"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlaCancelled {
    #[topic]
    pub sla_id: u64,
    pub provider: Address,
    pub refunded_amount: i128,
}

#[contractevent(topics = ["sla", "config"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigUpdated {
    pub treasury: Address,
    pub fee_bps: u32,
    pub oracle_registry: Address,
}

#[contractevent(topics = ["sla", "pause"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PauseChanged {
    pub paused: bool,
}

#[contractevent(topics = ["sla", "propose"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RebateProposed {
    #[topic]
    pub rebate_id: u64,
    #[topic]
    pub sla_id: u64,
    pub client: Address,
    pub payout: i128,
    pub fee: i128,
    pub unlock_at: u64,
}

#[contractevent(topics = ["sla", "challenge"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RebateChallenged {
    #[topic]
    pub rebate_id: u64,
    #[topic]
    pub sla_id: u64,
    pub provider: Address,
    pub reason_hash: BytesN<32>,
}

#[contractevent(topics = ["sla", "resolve"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeResolved {
    #[topic]
    pub rebate_id: u64,
    #[topic]
    pub sla_id: u64,
    pub upheld: bool,
    pub slashed_oracles: u32,
}

#[contractevent(topics = ["sla", "yield"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct YieldVaultUpdated {
    pub yield_vault: Option<Address>,
}

#[allow(clippy::too_many_arguments)]
pub fn emit_sla_created(
    env: &Env,
    sla_id: u64,
    provider: &Address,
    client: &Address,
    oracle_ids: &Vec<u64>,
    quorum: u32,
    metric_type: MetricType,
    threshold_bps: u32,
    collateral: i128,
    rebate_bps_per_unit: u32,
    dispute_window_secs: u64,
    start_time: u64,
    end_time: u64,
) {
    SlaCreated {
        sla_id,
        provider: provider.clone(),
        client: client.clone(),
        oracle_ids: oracle_ids.clone(),
        quorum,
        metric_type,
        threshold_bps,
        collateral,
        rebate_bps_per_unit,
        dispute_window_secs,
        start_time,
        end_time,
    }
    .publish(env);
}

pub fn emit_collateral_topped_up(env: &Env, sla_id: u64, amount: i128, new_collateral: i128) {
    CollateralToppedUp {
        sla_id,
        amount,
        new_collateral,
    }
    .publish(env);
}

pub fn emit_rebate_disbursed(
    env: &Env,
    sla_id: u64,
    client: &Address,
    breach_units: u32,
    observed_value: i64,
    nonce: u64,
    payout: i128,
    fee: i128,
    total_rebated: i128,
) {
    RebateDisbursed {
        sla_id,
        client: client.clone(),
        breach_units,
        observed_value,
        nonce,
        payout,
        fee,
        total_rebated,
    }
    .publish(env);
}

pub fn emit_collateral_released(
    env: &Env,
    sla_id: u64,
    provider: &Address,
    released_amount: i128,
    total_rebated: i128,
) {
    CollateralReleased {
        sla_id,
        provider: provider.clone(),
        released_amount,
        total_rebated,
    }
    .publish(env);
}

pub fn emit_sla_cancelled(env: &Env, sla_id: u64, provider: &Address, refunded_amount: i128) {
    SlaCancelled {
        sla_id,
        provider: provider.clone(),
        refunded_amount,
    }
    .publish(env);
}

pub fn emit_config_updated(
    env: &Env,
    treasury: &Address,
    fee_bps: u32,
    oracle_registry: &Address,
) {
    ConfigUpdated {
        treasury: treasury.clone(),
        fee_bps,
        oracle_registry: oracle_registry.clone(),
    }
    .publish(env);
}

pub fn emit_pause_changed(env: &Env, paused: bool) {
    PauseChanged { paused }.publish(env);
}

pub fn emit_rebate_proposed(
    env: &Env,
    rebate_id: u64,
    sla_id: u64,
    client: &Address,
    payout: i128,
    fee: i128,
    unlock_at: u64,
) {
    RebateProposed {
        rebate_id,
        sla_id,
        client: client.clone(),
        payout,
        fee,
        unlock_at,
    }
    .publish(env);
}

pub fn emit_rebate_challenged(
    env: &Env,
    rebate_id: u64,
    sla_id: u64,
    provider: &Address,
    reason_hash: &BytesN<32>,
) {
    RebateChallenged {
        rebate_id,
        sla_id,
        provider: provider.clone(),
        reason_hash: reason_hash.clone(),
    }
    .publish(env);
}

pub fn emit_dispute_resolved(
    env: &Env,
    rebate_id: u64,
    sla_id: u64,
    upheld: bool,
    slashed_oracles: u32,
) {
    DisputeResolved {
        rebate_id,
        sla_id,
        upheld,
        slashed_oracles,
    }
    .publish(env);
}

pub fn emit_yield_vault_updated(env: &Env, yield_vault: &Option<Address>) {
    YieldVaultUpdated {
        yield_vault: yield_vault.clone(),
    }
    .publish(env);
}
