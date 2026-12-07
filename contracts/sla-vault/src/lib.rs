#![no_std]

mod attestation;
mod errors;
mod events;
mod types;

#[cfg(test)]
mod test;

pub use attestation::{encode_attestation_payload, ATTESTATION_MAGIC, ATTESTATION_PAYLOAD_LEN};
pub use errors::SlaError;
pub use types::{
    BreachAttestation, Config, DataKey, MetricType, Oracle, OracleRegistryClient, SlaAgreement,
    SlaStatus,
};

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env};

const MAX_FEE_BPS: u32 = 500; // 5.00%
const BPS_DENOMINATOR: i128 = 10_000;
const REPORTING_GRACE_SECS: u64 = 86_400; // 24h post-window oracle reporting grace
const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 518_400;
const PERSISTENT_BUMP_AMOUNT: u32 = 3_110_400;

#[contract]
pub struct SlaVaultContract;

#[contractimpl]
impl SlaVaultContract {
    pub fn initialize(
        env: Env,
        admin: Address,
        token: Address,
        treasury: Address,
        oracle_registry: Address,
        fee_bps: u32,
        domain_id: BytesN<32>,
    ) -> Result<(), SlaError> {
        if env.storage().instance().has(&DataKey::Config) {
            return Err(SlaError::AlreadyInitialized);
        }
        if fee_bps > MAX_FEE_BPS {
            return Err(SlaError::InvalidFeeBps);
        }
        admin.require_auth();

        let config = Config {
            admin,
            token,
            treasury,
            oracle_registry,
            fee_bps,
            domain_id,
            paused: false,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::NextSlaId, &1u64);
        extend_instance(&env);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_sla(
        env: Env,
        provider: Address,
        client: Address,
        oracle_id: u64,
        metric_type: MetricType,
        threshold_bps: u32,
        rebate_bps_per_unit: u32,
        collateral: i128,
        start_time: u64,
        end_time: u64,
    ) -> Result<u64, SlaError> {
        let config = read_config(&env)?;
        if config.paused {
            return Err(SlaError::ContractPaused);
        }
        provider.require_auth();

        if collateral <= 0 {
            return Err(SlaError::InvalidAmount);
        }
        if end_time <= start_time {
            return Err(SlaError::InvalidSchedule);
        }
        if rebate_bps_per_unit == 0 || rebate_bps_per_unit > 10_000 {
            return Err(SlaError::InvalidRebateRate);
        }

        let oracle = fetch_active_oracle(&env, &config.oracle_registry, oracle_id)?;
        let _ = oracle;

        let token_client = token::Client::new(&env, &config.token);
        token_client.transfer(&provider, &env.current_contract_address(), &collateral);

        let sla_id: u64 = env.storage().instance().get(&DataKey::NextSlaId).unwrap_or(1);
        let sla = SlaAgreement {
            id: sla_id,
            provider: provider.clone(),
            client: client.clone(),
            oracle_id,
            metric_type,
            threshold_bps,
            rebate_bps_per_unit,
            collateral,
            rebated: 0,
            last_nonce: 0,
            start_time,
            end_time,
            status: SlaStatus::Active,
        };

        let key = DataKey::Sla(sla_id);
        env.storage().persistent().set(&key, &sla);
        extend_persistent(&env, &key);

        env.storage()
            .instance()
            .set(&DataKey::NextSlaId, &(sla_id + 1));
        extend_instance(&env);

        events::emit_sla_created(
            &env,
            sla_id,
            &provider,
            &client,
            oracle_id,
            metric_type,
            threshold_bps,
            collateral,
            rebate_bps_per_unit,
            start_time,
            end_time,
        );
        Ok(sla_id)
    }

    pub fn top_up_collateral(env: Env, sla_id: u64, amount: i128) -> Result<(), SlaError> {
        let config = read_config(&env)?;
        if config.paused {
            return Err(SlaError::ContractPaused);
        }
        if amount <= 0 {
            return Err(SlaError::InvalidAmount);
        }
        let key = DataKey::Sla(sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SlaError::SlaNotFound)?;

        if sla.status != SlaStatus::Active {
            return Err(SlaError::SlaNotActive);
        }
        sla.provider.require_auth();

        let token_client = token::Client::new(&env, &config.token);
        token_client.transfer(&sla.provider, &env.current_contract_address(), &amount);

        sla.collateral = sla
            .collateral
            .checked_add(amount)
            .ok_or(SlaError::InvalidAmount)?;
        env.storage().persistent().set(&key, &sla);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_collateral_topped_up(&env, sla_id, amount, sla.collateral);
        Ok(())
    }

    /// Permissionless execution: anyone can submit a valid Ed25519-signed oracle breach attestation
    /// to automatically compute and disburse a pro-rata rebate to the affected client.
    pub fn submit_breach_attestation(
        env: Env,
        attestation: BreachAttestation,
    ) -> Result<i128, SlaError> {
        let config = read_config(&env)?;
        if config.paused {
            return Err(SlaError::ContractPaused);
        }
        if attestation.breach_units == 0 {
            return Err(SlaError::InvalidBreachUnits);
        }

        let key = DataKey::Sla(attestation.sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SlaError::SlaNotFound)?;

        if sla.status != SlaStatus::Active {
            return Err(SlaError::SlaNotActive);
        }
        if sla.collateral <= sla.rebated {
            return Err(SlaError::CollateralExhausted);
        }
        if attestation.nonce <= sla.last_nonce {
            return Err(SlaError::InvalidNonce);
        }
        if attestation.attested_at > env.ledger().timestamp() {
            return Err(SlaError::FutureAttestation);
        }
        if attestation.attested_at < sla.start_time
            || attestation.attested_at > sla.end_time + REPORTING_GRACE_SECS
        {
            return Err(SlaError::OutsideSlaWindow);
        }
        if !is_threshold_breached(sla.metric_type, sla.threshold_bps, attestation.observed_value) {
            return Err(SlaError::ThresholdNotBreached);
        }

        let oracle = fetch_active_oracle(&env, &config.oracle_registry, sla.oracle_id)?;

        attestation::verify_attestation_signature(
            &env,
            &config.domain_id,
            &oracle.pubkey,
            attestation.sla_id,
            attestation.breach_units,
            attestation.observed_value,
            attestation.nonce,
            attestation.attested_at,
            &attestation.signature,
        );

        let raw_rebate = sla
            .collateral
            .checked_mul(attestation.breach_units as i128)
            .and_then(|v| v.checked_mul(sla.rebate_bps_per_unit as i128))
            .ok_or(SlaError::InvalidAmount)?
            / BPS_DENOMINATOR;
        let remaining = sla.collateral - sla.rebated;
        let rebate = if raw_rebate < remaining {
            raw_rebate
        } else {
            remaining
        };
        if rebate <= 0 {
            return Err(SlaError::InvalidAmount);
        }

        let fee = rebate
            .checked_mul(config.fee_bps as i128)
            .ok_or(SlaError::InvalidAmount)?
            / BPS_DENOMINATOR;
        let payout = rebate - fee;

        let token_client = token::Client::new(&env, &config.token);
        let contract_addr = env.current_contract_address();
        if payout > 0 {
            token_client.transfer(&contract_addr, &sla.client, &payout);
        }
        if fee > 0 {
            token_client.transfer(&contract_addr, &config.treasury, &fee);
        }

        sla.rebated += rebate;
        sla.last_nonce = attestation.nonce;
        env.storage().persistent().set(&key, &sla);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_rebate_disbursed(
            &env,
            sla.id,
            &sla.client,
            attestation.breach_units,
            attestation.observed_value,
            attestation.nonce,
            payout,
            fee,
            sla.rebated,
        );
        Ok(payout)
    }

    pub fn cancel_sla(env: Env, sla_id: u64) -> Result<i128, SlaError> {
        let config = read_config(&env)?;
        let key = DataKey::Sla(sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SlaError::SlaNotFound)?;

        if sla.status != SlaStatus::Active {
            return Err(SlaError::SlaNotActive);
        }
        sla.provider.require_auth();

        if env.ledger().timestamp() >= sla.start_time || sla.rebated > 0 {
            return Err(SlaError::SlaAlreadyStarted);
        }

        let refund = sla.collateral;
        if refund > 0 {
            let token_client = token::Client::new(&env, &config.token);
            token_client.transfer(&env.current_contract_address(), &sla.provider, &refund);
        }

        sla.status = SlaStatus::Cancelled;
        env.storage().persistent().set(&key, &sla);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_sla_cancelled(&env, sla.id, &sla.provider, refund);
        Ok(refund)
    }

    pub fn release_collateral(env: Env, sla_id: u64) -> Result<i128, SlaError> {
        let config = read_config(&env)?;
        let key = DataKey::Sla(sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(SlaError::SlaNotFound)?;

        if sla.status != SlaStatus::Active {
            return Err(SlaError::SlaNotActive);
        }
        sla.provider.require_auth();

        if env.ledger().timestamp() < sla.end_time + REPORTING_GRACE_SECS {
            return Err(SlaError::ReportingWindowOpen);
        }

        let release_amount = sla.collateral - sla.rebated;
        if release_amount > 0 {
            let token_client = token::Client::new(&env, &config.token);
            token_client.transfer(
                &env.current_contract_address(),
                &sla.provider,
                &release_amount,
            );
        }

        sla.status = SlaStatus::Settled;
        env.storage().persistent().set(&key, &sla);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_collateral_released(&env, sla.id, &sla.provider, release_amount, sla.rebated);
        Ok(release_amount)
    }

    pub fn update_config(
        env: Env,
        treasury: Option<Address>,
        fee_bps: Option<u32>,
        oracle_registry: Option<Address>,
    ) -> Result<(), SlaError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();

        if let Some(new_fee) = fee_bps {
            if new_fee > MAX_FEE_BPS {
                return Err(SlaError::InvalidFeeBps);
            }
            config.fee_bps = new_fee;
        }
        if let Some(new_treasury) = treasury {
            config.treasury = new_treasury;
        }
        if let Some(new_registry) = oracle_registry {
            config.oracle_registry = new_registry;
        }

        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);
        events::emit_config_updated(
            &env,
            &config.treasury,
            config.fee_bps,
            &config.oracle_registry,
        );
        Ok(())
    }

    pub fn set_admin(env: Env, new_admin: Address) -> Result<(), SlaError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();
        config.admin = new_admin;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<(), SlaError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();
        config.paused = paused;
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);
        events::emit_pause_changed(&env, paused);
        Ok(())
    }

    #[allow(deprecated)]
    pub fn upgrade(env: Env, new_wasm_hash: BytesN<32>) -> Result<(), SlaError> {
        let config = read_config(&env)?;
        config.admin.require_auth();
        env.deployer().update_current_contract_wasm(new_wasm_hash);
        Ok(())
    }

    pub fn get_sla(env: Env, sla_id: u64) -> Result<SlaAgreement, SlaError> {
        let key = DataKey::Sla(sla_id);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(SlaError::SlaNotFound)
    }

    pub fn get_config(env: Env) -> Result<Config, SlaError> {
        read_config(&env)
    }

    pub fn get_domain_id(env: Env) -> Result<BytesN<32>, SlaError> {
        Ok(read_config(&env)?.domain_id)
    }

    pub fn sla_count(env: Env) -> u64 {
        let next_id: u64 = env.storage().instance().get(&DataKey::NextSlaId).unwrap_or(1);
        next_id.saturating_sub(1)
    }

    pub fn remaining_collateral(env: Env, sla_id: u64) -> Result<i128, SlaError> {
        let sla = Self::get_sla(env, sla_id)?;
        Ok(sla.collateral - sla.rebated)
    }
}

fn fetch_active_oracle(
    env: &Env,
    registry: &Address,
    oracle_id: u64,
) -> Result<Oracle, SlaError> {
    let client = OracleRegistryClient::new(env, registry);
    let oracle = client
        .try_get_oracle(&oracle_id)
        .map_err(|_| SlaError::OracleInactive)?
        .map_err(|_| SlaError::OracleInactive)?;
    if !oracle.active {
        return Err(SlaError::OracleInactive);
    }
    Ok(oracle)
}

fn is_threshold_breached(metric_type: MetricType, threshold_bps: u32, observed_value: i64) -> bool {
    let threshold = threshold_bps as i64;
    match metric_type {
        MetricType::CloudUptime => observed_value < threshold,
        MetricType::FreightDelivery | MetricType::ColdChainTemp => observed_value > threshold,
    }
}

fn read_config(env: &Env) -> Result<Config, SlaError> {
    env.storage()
        .instance()
        .get(&DataKey::Config)
        .ok_or(SlaError::NotInitialized)
}

fn extend_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn extend_persistent(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PERSISTENT_LIFETIME_THRESHOLD, PERSISTENT_BUMP_AMOUNT);
}
