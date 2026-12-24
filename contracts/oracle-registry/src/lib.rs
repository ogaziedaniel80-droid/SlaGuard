#![no_std]

mod errors;
mod events;
mod types;

#[cfg(test)]
mod test;

pub use errors::OracleError;
pub use types::{DataKey, Oracle, StakingConfig};

use soroban_sdk::{contract, contractimpl, token, Address, BytesN, Env, String};

const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280;
const INSTANCE_BUMP_AMOUNT: u32 = 518_400;
const PERSISTENT_LIFETIME_THRESHOLD: u32 = 518_400;
const PERSISTENT_BUMP_AMOUNT: u32 = 3_110_400;

#[contract]
pub struct OracleRegistryContract;

#[contractimpl]
impl OracleRegistryContract {
    pub fn initialize(env: Env, admin: Address) -> Result<(), OracleError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(OracleError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::NextId, &1u64);
        extend_instance(&env);
        Ok(())
    }

    pub fn register_oracle(
        env: Env,
        owner: Address,
        name: String,
        category: String,
        pubkey: BytesN<32>,
    ) -> Result<u64, OracleError> {
        ensure_initialized(&env)?;
        owner.require_auth();

        let id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        let now = env.ledger().timestamp();

        let active = if let Some(staking) = read_staking_config(&env) {
            staking.min_stake == 0
        } else {
            true
        };

        let oracle = Oracle {
            id,
            owner: owner.clone(),
            name: name.clone(),
            category: category.clone(),
            pubkey: pubkey.clone(),
            active,
            staked_amount: 0,
            slashed_amount: 0,
            created_at: now,
            updated_at: now,
        };

        let key = DataKey::Oracle(id);
        env.storage().persistent().set(&key, &oracle);
        extend_persistent(&env, &key);

        env.storage().instance().set(&DataKey::NextId, &(id + 1));
        extend_instance(&env);

        events::emit_oracle_registered(&env, id, &owner, &name, &category, &pubkey);
        Ok(id)
    }

    pub fn rotate_pubkey(
        env: Env,
        oracle_id: u64,
        new_pubkey: BytesN<32>,
    ) -> Result<(), OracleError> {
        ensure_initialized(&env)?;
        let key = DataKey::Oracle(oracle_id);
        let mut oracle: Oracle = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(OracleError::OracleNotFound)?;

        oracle.owner.require_auth();
        oracle.pubkey = new_pubkey.clone();
        oracle.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &oracle);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_oracle_key_rotated(&env, oracle_id, &new_pubkey);
        Ok(())
    }

    pub fn set_oracle_status(
        env: Env,
        caller: Address,
        oracle_id: u64,
        active: bool,
    ) -> Result<(), OracleError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(OracleError::NotInitialized)?;

        let key = DataKey::Oracle(oracle_id);
        let mut oracle: Oracle = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(OracleError::OracleNotFound)?;

        if caller != oracle.owner && caller != admin {
            return Err(OracleError::Unauthorized);
        }
        caller.require_auth();

        if active {
            if let Some(staking) = read_staking_config(&env) {
                if oracle.staked_amount < staking.min_stake {
                    return Err(OracleError::InsufficientStake);
                }
            }
        }

        oracle.active = active;
        oracle.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &oracle);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_oracle_status(&env, oracle_id, active);
        Ok(())
    }

    pub fn get_oracle(env: Env, oracle_id: u64) -> Result<Oracle, OracleError> {
        let key = DataKey::Oracle(oracle_id);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(OracleError::OracleNotFound)
    }

    pub fn is_active(env: Env, oracle_id: u64) -> bool {
        let key = DataKey::Oracle(oracle_id);
        let Some(oracle) = env.storage().persistent().get::<_, Oracle>(&key) else {
            return false;
        };
        if !oracle.active {
            return false;
        }
        if let Some(staking) = read_staking_config(&env) {
            return oracle.staked_amount >= staking.min_stake;
        }
        true
    }

    pub fn oracle_count(env: Env) -> u64 {
        let next_id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        next_id.saturating_sub(1)
    }

    pub fn configure_staking(
        env: Env,
        token: Address,
        min_stake: i128,
    ) -> Result<(), OracleError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        if min_stake < 0 {
            return Err(OracleError::InvalidAmount);
        }
        let cfg = StakingConfig { token, min_stake };
        env.storage().instance().set(&DataKey::StakingConfig, &cfg);
        extend_instance(&env);
        Ok(())
    }

    pub fn set_authorized_slasher(
        env: Env,
        slasher: Address,
        authorized: bool,
    ) -> Result<(), OracleError> {
        let admin = read_admin(&env)?;
        admin.require_auth();
        let key = DataKey::AuthorizedSlasher(slasher);
        if authorized {
            env.storage().persistent().set(&key, &true);
            extend_persistent(&env, &key);
        } else {
            env.storage().persistent().remove(&key);
        }
        extend_instance(&env);
        Ok(())
    }

    pub fn stake_oracle(env: Env, oracle_id: u64, amount: i128) -> Result<i128, OracleError> {
        ensure_initialized(&env)?;
        if amount <= 0 {
            return Err(OracleError::InvalidAmount);
        }
        let staking = read_staking_config(&env).ok_or(OracleError::StakingNotConfigured)?;
        let key = DataKey::Oracle(oracle_id);
        let mut oracle: Oracle = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(OracleError::OracleNotFound)?;

        oracle.owner.require_auth();

        let token_client = token::Client::new(&env, &staking.token);
        token_client.transfer(&oracle.owner, &env.current_contract_address(), &amount);

        oracle.staked_amount = oracle
            .staked_amount
            .checked_add(amount)
            .ok_or(OracleError::InvalidAmount)?;
        if oracle.staked_amount >= staking.min_stake {
            oracle.active = true;
        }
        oracle.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &oracle);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_oracle_staked(&env, oracle_id, amount, oracle.staked_amount);
        Ok(oracle.staked_amount)
    }

    pub fn unstake_oracle(env: Env, oracle_id: u64, amount: i128) -> Result<i128, OracleError> {
        ensure_initialized(&env)?;
        if amount <= 0 {
            return Err(OracleError::InvalidAmount);
        }
        let staking = read_staking_config(&env).ok_or(OracleError::StakingNotConfigured)?;
        let key = DataKey::Oracle(oracle_id);
        let mut oracle: Oracle = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(OracleError::OracleNotFound)?;

        oracle.owner.require_auth();

        if amount > oracle.staked_amount {
            return Err(OracleError::InsufficientStake);
        }
        let remaining = oracle.staked_amount - amount;
        if oracle.active && remaining < staking.min_stake {
            return Err(OracleError::InsufficientStake);
        }

        let token_client = token::Client::new(&env, &staking.token);
        token_client.transfer(&env.current_contract_address(), &oracle.owner, &amount);

        oracle.staked_amount = remaining;
        oracle.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &oracle);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_oracle_unstaked(&env, oracle_id, amount, oracle.staked_amount);
        Ok(oracle.staked_amount)
    }

    pub fn slash_oracle(
        env: Env,
        caller: Address,
        oracle_id: u64,
        amount: i128,
        recipient: Address,
    ) -> Result<i128, OracleError> {
        if amount <= 0 {
            return Err(OracleError::InvalidAmount);
        }
        let admin = read_admin(&env)?;
        let is_slasher = caller == admin
            || env
                .storage()
                .persistent()
                .get::<_, bool>(&DataKey::AuthorizedSlasher(caller.clone()))
                .unwrap_or(false);
        if !is_slasher {
            return Err(OracleError::Unauthorized);
        }
        caller.require_auth();

        let staking = read_staking_config(&env).ok_or(OracleError::StakingNotConfigured)?;
        let key = DataKey::Oracle(oracle_id);
        let mut oracle: Oracle = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(OracleError::OracleNotFound)?;

        let slashed = if amount < oracle.staked_amount {
            amount
        } else {
            oracle.staked_amount
        };
        if slashed > 0 {
            let token_client = token::Client::new(&env, &staking.token);
            token_client.transfer(&env.current_contract_address(), &recipient, &slashed);
            oracle.staked_amount -= slashed;
            oracle.slashed_amount = oracle
                .slashed_amount
                .checked_add(slashed)
                .ok_or(OracleError::InvalidAmount)?;
        }

        if oracle.staked_amount < staking.min_stake {
            oracle.active = false;
        }
        oracle.updated_at = env.ledger().timestamp();

        env.storage().persistent().set(&key, &oracle);
        extend_persistent(&env, &key);
        extend_instance(&env);

        events::emit_oracle_slashed(
            &env,
            oracle_id,
            slashed,
            &recipient,
            oracle.staked_amount,
            oracle.active,
        );
        Ok(slashed)
    }

    pub fn get_staking_config(env: Env) -> Option<StakingConfig> {
        read_staking_config(&env)
    }

    pub fn is_authorized_slasher(env: Env, slasher: Address) -> bool {
        env.storage()
            .persistent()
            .get::<_, bool>(&DataKey::AuthorizedSlasher(slasher))
            .unwrap_or(false)
    }

    pub fn has_sufficient_stake(env: Env, oracle_id: u64) -> bool {
        let Some(staking) = read_staking_config(&env) else {
            return true;
        };
        let key = DataKey::Oracle(oracle_id);
        env.storage()
            .persistent()
            .get::<_, Oracle>(&key)
            .map(|o| o.staked_amount >= staking.min_stake)
            .unwrap_or(false)
    }
}

fn read_admin(env: &Env) -> Result<Address, OracleError> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(OracleError::NotInitialized)
}

fn read_staking_config(env: &Env) -> Option<StakingConfig> {
    env.storage().instance().get(&DataKey::StakingConfig)
}

fn ensure_initialized(env: &Env) -> Result<(), OracleError> {
    if !env.storage().instance().has(&DataKey::Admin) {
        return Err(OracleError::NotInitialized);
    }
    Ok(())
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
