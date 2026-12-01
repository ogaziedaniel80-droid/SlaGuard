#![no_std]

mod errors;
mod events;
mod types;

#[cfg(test)]
mod test;

pub use errors::OracleError;
pub use types::{DataKey, Oracle};

use soroban_sdk::{contract, contractimpl, Address, BytesN, Env, String};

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

        let oracle = Oracle {
            id,
            owner: owner.clone(),
            name: name.clone(),
            category: category.clone(),
            pubkey: pubkey.clone(),
            active: true,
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
        env.storage()
            .persistent()
            .get::<_, Oracle>(&key)
            .map(|o| o.active)
            .unwrap_or(false)
    }

    pub fn oracle_count(env: Env) -> u64 {
        let next_id: u64 = env.storage().instance().get(&DataKey::NextId).unwrap_or(1);
        next_id.saturating_sub(1)
    }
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
