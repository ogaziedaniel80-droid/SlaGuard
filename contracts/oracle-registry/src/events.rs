use soroban_sdk::{contractevent, Address, BytesN, Env, String};

#[contractevent(topics = ["ora", "new"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleRegistered {
    #[topic]
    pub oracle_id: u64,
    pub owner: Address,
    pub name: String,
    pub category: String,
    pub pubkey: BytesN<32>,
}

#[contractevent(topics = ["ora", "key"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleKeyRotated {
    #[topic]
    pub oracle_id: u64,
    pub new_pubkey: BytesN<32>,
}

#[contractevent(topics = ["ora", "status"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleStatusChanged {
    #[topic]
    pub oracle_id: u64,
    pub active: bool,
}

pub fn emit_oracle_registered(
    env: &Env,
    oracle_id: u64,
    owner: &Address,
    name: &String,
    category: &String,
    pubkey: &BytesN<32>,
) {
    OracleRegistered {
        oracle_id,
        owner: owner.clone(),
        name: name.clone(),
        category: category.clone(),
        pubkey: pubkey.clone(),
    }
    .publish(env);
}

pub fn emit_oracle_key_rotated(env: &Env, oracle_id: u64, new_pubkey: &BytesN<32>) {
    OracleKeyRotated {
        oracle_id,
        new_pubkey: new_pubkey.clone(),
    }
    .publish(env);
}

pub fn emit_oracle_status(env: &Env, oracle_id: u64, active: bool) {
    OracleStatusChanged { oracle_id, active }.publish(env);
}
