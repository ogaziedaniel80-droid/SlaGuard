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
    BreachAttestation, Config, DataKey, MetricType, Oracle, OracleRegistryClient, OracleSignature,
    PendingRebate, RebateStatus, SlaAgreement, SlaStatus, SlaSummary, YieldVaultClient,
};

use soroban_sdk::auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation};
use soroban_sdk::{contract, contractimpl, token, vec, Address, BytesN, Env, IntoVal, Symbol, Vec};

const MAX_FEE_BPS: u32 = 500; // 5.00%
const BPS_DENOMINATOR: i128 = 10_000;
const REPORTING_GRACE_SECS: u64 = 86_400; // 24h post-window oracle reporting grace
const MAX_QUORUM_ORACLES: u32 = 5;
const MAX_DISPUTE_WINDOW_SECS: u64 = 7 * 86_400; // 7 days max challenge window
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
            yield_vault: None,
        };
        env.storage().instance().set(&DataKey::Config, &config);
        env.storage().instance().set(&DataKey::NextSlaId, &1u64);
        env.storage().instance().set(&DataKey::NextRebateId, &1u64);
        extend_instance(&env);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_sla(
        env: Env,
        provider: Address,
        client: Address,
        oracle_ids: Vec<u64>,
        quorum: u32,
        metric_type: MetricType,
        threshold_bps: u32,
        rebate_bps_per_unit: u32,
        collateral: i128,
        dispute_window_secs: u64,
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
        if dispute_window_secs > MAX_DISPUTE_WINDOW_SECS {
            return Err(SlaError::InvalidSchedule);
        }

        let oracle_count = oracle_ids.len();
        if oracle_count == 0
            || oracle_count > MAX_QUORUM_ORACLES
            || quorum == 0
            || quorum > oracle_count
        {
            return Err(SlaError::InvalidQuorum);
        }

        for i in 0..oracle_count {
            let oid = oracle_ids.get(i).unwrap();
            for j in (i + 1)..oracle_count {
                if oracle_ids.get(j).unwrap() == oid {
                    return Err(SlaError::DuplicateOracle);
                }
            }
            let _ = fetch_active_oracle(&env, &config.oracle_registry, oid)?;
        }

        let token_client = token::Client::new(&env, &config.token);
        let self_addr = env.current_contract_address();
        token_client.transfer(&provider, &self_addr, &collateral);

        let yield_shares = deposit_into_yield_vault(&env, &config, collateral);

        let sla_id: u64 = env.storage().instance().get(&DataKey::NextSlaId).unwrap_or(1);
        let sla = SlaAgreement {
            id: sla_id,
            provider: provider.clone(),
            client: client.clone(),
            oracle_ids: oracle_ids.clone(),
            quorum,
            metric_type,
            threshold_bps,
            rebate_bps_per_unit,
            collateral,
            rebated: 0,
            pending_rebated: 0,
            yield_shares,
            active_disputes: 0,
            dispute_window_secs,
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
            &oracle_ids,
            quorum,
            metric_type,
            threshold_bps,
            collateral,
            rebate_bps_per_unit,
            dispute_window_secs,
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

        let new_shares = deposit_into_yield_vault(&env, &config, amount);
        sla.yield_shares = sla
            .yield_shares
            .checked_add(new_shares)
            .ok_or(SlaError::InvalidAmount)?;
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

    /// Permissionless execution: anyone can submit a valid M-of-N Ed25519-signed oracle breach
    /// attestation to disburse a pro-rata rebate (immediately if dispute_window_secs == 0,
    /// or queued as a PendingRebate if dispute_window_secs > 0).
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
        let available = sla.collateral - sla.rebated - sla.pending_rebated;
        if available <= 0 {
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

        let sig_count = attestation.oracle_signatures.len();
        if sig_count < sla.quorum {
            return Err(SlaError::InsufficientQuorum);
        }

        let mut signing_oracles: Vec<u64> = Vec::new(&env);
        for i in 0..sig_count {
            let osig = attestation.oracle_signatures.get(i).unwrap();
            if !sla_contains_oracle(&sla.oracle_ids, osig.oracle_id) {
                return Err(SlaError::OracleNotAuthorizedForSla);
            }
            if sla_contains_oracle(&signing_oracles, osig.oracle_id) {
                return Err(SlaError::DuplicateOracle);
            }
            let oracle = fetch_active_oracle(&env, &config.oracle_registry, osig.oracle_id)?;
            attestation::verify_attestation_signature(
                &env,
                &config.domain_id,
                &oracle.pubkey,
                attestation.sla_id,
                attestation.breach_units,
                attestation.observed_value,
                attestation.nonce,
                attestation.attested_at,
                &osig.signature,
            );
            signing_oracles.push_back(osig.oracle_id);
        }

        let raw_rebate = sla
            .collateral
            .checked_mul(attestation.breach_units as i128)
            .and_then(|v| v.checked_mul(sla.rebate_bps_per_unit as i128))
            .ok_or(SlaError::InvalidAmount)?
            / BPS_DENOMINATOR;
        let rebate = if raw_rebate < available {
            raw_rebate
        } else {
            available
        };
        if rebate <= 0 {
            return Err(SlaError::InvalidAmount);
        }

        let fee = rebate
            .checked_mul(config.fee_bps as i128)
            .ok_or(SlaError::InvalidAmount)?
            / BPS_DENOMINATOR;
        let payout = rebate - fee;

        sla.last_nonce = attestation.nonce;

        if sla.dispute_window_secs == 0 {
            disburse_rebate_tokens(&env, &config, &mut sla, rebate, payout, fee);
            sla.rebated += rebate;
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
            return Ok(payout);
        }

        let now = env.ledger().timestamp();
        let unlock_at = now + sla.dispute_window_secs;
        let rebate_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextRebateId)
            .unwrap_or(1);

        let pending = PendingRebate {
            id: rebate_id,
            sla_id: sla.id,
            client: sla.client.clone(),
            breach_units: attestation.breach_units,
            observed_value: attestation.observed_value,
            nonce: attestation.nonce,
            rebate,
            payout,
            fee,
            proposed_at: now,
            unlock_at,
            status: RebateStatus::Pending,
            oracle_ids: signing_oracles,
            reason_hash: BytesN::from_array(&env, &[0u8; 32]),
        };

        let rkey = DataKey::PendingRebate(rebate_id);
        env.storage().persistent().set(&rkey, &pending);
        extend_persistent(&env, &rkey);
        env.storage()
            .instance()
            .set(&DataKey::NextRebateId, &(rebate_id + 1));

        sla.pending_rebated += rebate;
        env.storage().persistent().set(&key, &sla);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_rebate_proposed(&env, rebate_id, sla.id, &sla.client, payout, fee, unlock_at);
        Ok(payout)
    }

    /// Finalize an undisputed pending rebate after its challenge window expires.
    pub fn finalize_rebate(env: Env, rebate_id: u64) -> Result<i128, SlaError> {
        let config = read_config(&env)?;
        if config.paused {
            return Err(SlaError::ContractPaused);
        }
        let rkey = DataKey::PendingRebate(rebate_id);
        let mut pending: PendingRebate = env
            .storage()
            .persistent()
            .get(&rkey)
            .ok_or(SlaError::RebateNotFound)?;

        if pending.status != RebateStatus::Pending {
            return Err(SlaError::RebateNotPending);
        }
        if env.ledger().timestamp() < pending.unlock_at {
            return Err(SlaError::DisputeWindowActive);
        }

        let skey = DataKey::Sla(pending.sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&skey)
            .ok_or(SlaError::SlaNotFound)?;

        disburse_rebate_tokens(&env, &config, &mut sla, pending.rebate, pending.payout, pending.fee);

        sla.pending_rebated -= pending.rebate;
        sla.rebated += pending.rebate;
        pending.status = RebateStatus::Finalized;

        env.storage().persistent().set(&rkey, &pending);
        env.storage().persistent().set(&skey, &sla);
        extend_persistent(&env, &rkey);
        extend_persistent(&env, &skey);
        extend_instance(&env);

        events::emit_rebate_disbursed(
            &env,
            sla.id,
            &pending.client,
            pending.breach_units,
            pending.observed_value,
            pending.nonce,
            pending.payout,
            pending.fee,
            sla.rebated,
        );
        Ok(pending.payout)
    }

    /// Provider challenges a pending rebate before its dispute window closes.
    pub fn challenge_rebate(
        env: Env,
        rebate_id: u64,
        reason_hash: BytesN<32>,
    ) -> Result<(), SlaError> {
        let config = read_config(&env)?;
        if config.paused {
            return Err(SlaError::ContractPaused);
        }
        let rkey = DataKey::PendingRebate(rebate_id);
        let mut pending: PendingRebate = env
            .storage()
            .persistent()
            .get(&rkey)
            .ok_or(SlaError::RebateNotFound)?;

        if pending.status != RebateStatus::Pending {
            return Err(SlaError::RebateNotPending);
        }
        if env.ledger().timestamp() >= pending.unlock_at {
            return Err(SlaError::DisputeWindowClosed);
        }

        let skey = DataKey::Sla(pending.sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&skey)
            .ok_or(SlaError::SlaNotFound)?;

        sla.provider.require_auth();

        pending.status = RebateStatus::Disputed;
        pending.reason_hash = reason_hash.clone();
        sla.active_disputes += 1;

        env.storage().persistent().set(&rkey, &pending);
        env.storage().persistent().set(&skey, &sla);
        extend_persistent(&env, &rkey);
        extend_persistent(&env, &skey);
        extend_instance(&env);

        events::emit_rebate_challenged(&env, rebate_id, sla.id, &sla.provider, &reason_hash);
        Ok(())
    }

    /// Admin/arbiter resolves a disputed rebate, optionally slashing signing oracles if rejected.
    pub fn resolve_dispute(
        env: Env,
        rebate_id: u64,
        uphold_rebate: bool,
        slash_amount_per_oracle: i128,
    ) -> Result<(), SlaError> {
        let config = read_config(&env)?;
        config.admin.require_auth();

        let rkey = DataKey::PendingRebate(rebate_id);
        let mut pending: PendingRebate = env
            .storage()
            .persistent()
            .get(&rkey)
            .ok_or(SlaError::RebateNotFound)?;

        if pending.status != RebateStatus::Disputed {
            return Err(SlaError::RebateNotDisputed);
        }

        let skey = DataKey::Sla(pending.sla_id);
        let mut sla: SlaAgreement = env
            .storage()
            .persistent()
            .get(&skey)
            .ok_or(SlaError::SlaNotFound)?;

        sla.active_disputes = sla.active_disputes.saturating_sub(1);
        sla.pending_rebated -= pending.rebate;

        let mut slashed_count: u32 = 0;
        if uphold_rebate {
            disburse_rebate_tokens(&env, &config, &mut sla, pending.rebate, pending.payout, pending.fee);
            sla.rebated += pending.rebate;
            pending.status = RebateStatus::Finalized;
            events::emit_rebate_disbursed(
                &env,
                sla.id,
                &pending.client,
                pending.breach_units,
                pending.observed_value,
                pending.nonce,
                pending.payout,
                pending.fee,
                sla.rebated,
            );
        } else {
            pending.status = RebateStatus::Rejected;
            if slash_amount_per_oracle > 0 {
                let registry = OracleRegistryClient::new(&env, &config.oracle_registry);
                let self_addr = env.current_contract_address();
                for i in 0..pending.oracle_ids.len() {
                    let oid = pending.oracle_ids.get(i).unwrap();
                    if let Ok(Ok(slashed)) = registry.try_slash_oracle(
                        &self_addr,
                        &oid,
                        &slash_amount_per_oracle,
                        &sla.provider,
                    ) {
                        if slashed > 0 {
                            slashed_count += 1;
                        }
                    }
                }
            }
        }

        env.storage().persistent().set(&rkey, &pending);
        env.storage().persistent().set(&skey, &sla);
        extend_persistent(&env, &rkey);
        extend_persistent(&env, &skey);
        extend_instance(&env);

        events::emit_dispute_resolved(&env, rebate_id, sla.id, uphold_rebate, slashed_count);
        Ok(())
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

        let refund = release_remaining_funds(&env, &config, &mut sla);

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
        if sla.pending_rebated > 0 || sla.active_disputes > 0 {
            return Err(SlaError::PendingRebatesExist);
        }

        let release_amount = release_remaining_funds(&env, &config, &mut sla);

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

    pub fn set_yield_vault(env: Env, yield_vault: Option<Address>) -> Result<(), SlaError> {
        let mut config = read_config(&env)?;
        config.admin.require_auth();
        config.yield_vault = yield_vault.clone();
        env.storage().instance().set(&DataKey::Config, &config);
        extend_instance(&env);
        events::emit_yield_vault_updated(&env, &yield_vault);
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
        Ok(sla.collateral - sla.rebated - sla.pending_rebated)
    }

    pub fn get_pending_rebate(env: Env, rebate_id: u64) -> Result<PendingRebate, SlaError> {
        let key = DataKey::PendingRebate(rebate_id);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(SlaError::RebateNotFound)
    }

    pub fn rebate_count(env: Env) -> u64 {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextRebateId)
            .unwrap_or(1);
        next_id.saturating_sub(1)
    }

    /// Lightweight summary for downstream DeFi, factoring, or insurance contracts.
    pub fn get_sla_summary(env: Env, sla_id: u64) -> Result<SlaSummary, SlaError> {
        let sla = Self::get_sla(env, sla_id)?;
        let available_collateral = sla.collateral - sla.rebated - sla.pending_rebated;
        Ok(SlaSummary {
            id: sla.id,
            provider: sla.provider,
            client: sla.client,
            status: sla.status,
            collateral: sla.collateral,
            rebated: sla.rebated,
            pending_rebated: sla.pending_rebated,
            available_collateral,
            yield_shares: sla.yield_shares,
            active_disputes: sla.active_disputes,
            quorum: sla.quorum,
            start_time: sla.start_time,
            end_time: sla.end_time,
        })
    }

    /// Composable health check for downstream protocols verifying SLA backing.
    pub fn is_sla_healthy(env: Env, sla_id: u64) -> bool {
        let key = DataKey::Sla(sla_id);
        let Some(sla) = env.storage().persistent().get::<_, SlaAgreement>(&key) else {
            return false;
        };
        let available = sla.collateral - sla.rebated - sla.pending_rebated;
        sla.status == SlaStatus::Active
            && available > 0
            && sla.active_disputes == 0
            && env.ledger().timestamp() <= sla.end_time
    }

    /// Returns current underlying value of the SLA's locked collateral (including accrued yield).
    pub fn preview_sla_value(env: Env, sla_id: u64) -> Result<i128, SlaError> {
        let config = read_config(&env)?;
        let sla = Self::get_sla(env.clone(), sla_id)?;
        if sla.yield_shares > 0 {
            if let Some(yv_addr) = config.yield_vault {
                let yv = YieldVaultClient::new(&env, &yv_addr);
                return Ok(yv.preview_redeem(&sla.yield_shares));
            }
        }
        Ok(sla.collateral - sla.rebated)
    }
}

fn deposit_into_yield_vault(env: &Env, config: &Config, amount: i128) -> i128 {
    let Some(yv_addr) = &config.yield_vault else {
        return 0;
    };
    if amount <= 0 {
        return 0;
    }
    let self_addr = env.current_contract_address();
    env.authorize_as_current_contract(vec![
        env,
        InvokerContractAuthEntry::Contract(SubContractInvocation {
            context: ContractContext {
                contract: config.token.clone(),
                fn_name: Symbol::new(env, "transfer"),
                args: (self_addr.clone(), yv_addr.clone(), amount).into_val(env),
            },
            sub_invocations: vec![env],
        }),
    ]);
    let yv = YieldVaultClient::new(env, yv_addr);
    yv.deposit(&self_addr, &amount)
}

fn release_remaining_funds(env: &Env, config: &Config, sla: &mut SlaAgreement) -> i128 {
    if sla.yield_shares > 0 {
        if let Some(yv_addr) = &config.yield_vault {
            let yv = YieldVaultClient::new(env, yv_addr);
            let shares = sla.yield_shares;
            sla.yield_shares = 0;
            return yv.withdraw(&sla.provider, &shares);
        }
    }
    let release_amount = sla.collateral - sla.rebated;
    if release_amount > 0 {
        let token_client = token::Client::new(env, &config.token);
        token_client.transfer(&env.current_contract_address(), &sla.provider, &release_amount);
    }
    release_amount
}

fn disburse_rebate_tokens(
    env: &Env,
    config: &Config,
    sla: &mut SlaAgreement,
    rebate: i128,
    payout: i128,
    fee: i128,
) {
    let self_addr = env.current_contract_address();
    if sla.yield_shares > 0 {
        if let Some(yv_addr) = &config.yield_vault {
            let yv = YieldVaultClient::new(env, yv_addr);
            let total_value = yv.preview_redeem(&sla.yield_shares);
            if total_value > 0 {
                let mut shares_needed = (rebate * sla.yield_shares + total_value - 1) / total_value;
                if shares_needed > sla.yield_shares {
                    shares_needed = sla.yield_shares;
                }
                if shares_needed > 0 {
                    sla.yield_shares -= shares_needed;
                    let _ = yv.withdraw(&self_addr, &shares_needed);
                }
            }
        }
    }
    let token_client = token::Client::new(env, &config.token);
    if payout > 0 {
        token_client.transfer(&self_addr, &sla.client, &payout);
    }
    if fee > 0 {
        token_client.transfer(&self_addr, &config.treasury, &fee);
    }
}

fn sla_contains_oracle(oracles: &Vec<u64>, target: u64) -> bool {
    for i in 0..oracles.len() {
        if oracles.get(i).unwrap() == target {
            return true;
        }
    }
    false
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
        MetricType::CloudUptime | MetricType::CustomBelow => observed_value < threshold,
        MetricType::FreightDelivery | MetricType::ColdChainTemp | MetricType::CustomAbove => {
            observed_value > threshold
        }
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
