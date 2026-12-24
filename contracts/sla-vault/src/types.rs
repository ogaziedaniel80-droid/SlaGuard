use soroban_sdk::{contractclient, contracttype, Address, BytesN, Env, String, Vec};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Oracle {
    pub id: u64,
    pub owner: Address,
    pub name: String,
    pub category: String,
    pub pubkey: BytesN<32>,
    pub active: bool,
    pub staked_amount: i128,
    pub slashed_amount: i128,
    pub created_at: u64,
    pub updated_at: u64,
}

#[allow(dead_code)]
#[contractclient(name = "OracleRegistryClient")]
pub trait OracleRegistryInterface {
    fn get_oracle(env: Env, oracle_id: u64) -> Oracle;
    fn is_active(env: Env, oracle_id: u64) -> bool;
    fn slash_oracle(
        env: Env,
        caller: Address,
        oracle_id: u64,
        amount: i128,
        recipient: Address,
    ) -> i128;
}

#[allow(dead_code)]
#[contractclient(name = "YieldVaultClient")]
pub trait YieldVaultInterface {
    fn deposit(env: Env, from: Address, amount: i128) -> i128;
    fn withdraw(env: Env, to: Address, shares: i128) -> i128;
    fn preview_redeem(env: Env, shares: i128) -> i128;
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MetricType {
    CloudUptime = 0,
    FreightDelivery = 1,
    ColdChainTemp = 2,
    CustomBelow = 3,
    CustomAbove = 4,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum SlaStatus {
    Active = 0,
    Settled = 1,
    Cancelled = 2,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RebateStatus {
    Pending = 0,
    Finalized = 1,
    Disputed = 2,
    Rejected = 3,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    pub treasury: Address,
    pub oracle_registry: Address,
    pub fee_bps: u32,
    pub domain_id: BytesN<32>,
    pub paused: bool,
    pub yield_vault: Option<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlaAgreement {
    pub id: u64,
    pub provider: Address,
    pub client: Address,
    pub oracle_ids: Vec<u64>,
    pub quorum: u32,
    pub metric_type: MetricType,
    pub threshold_bps: u32,
    pub rebate_bps_per_unit: u32,
    pub collateral: i128,
    pub rebated: i128,
    pub pending_rebated: i128,
    pub yield_shares: i128,
    pub active_disputes: u32,
    pub dispute_window_secs: u64,
    pub last_nonce: u64,
    pub start_time: u64,
    pub end_time: u64,
    pub status: SlaStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleSignature {
    pub oracle_id: u64,
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BreachAttestation {
    pub sla_id: u64,
    pub breach_units: u32,
    pub observed_value: i64,
    pub nonce: u64,
    pub attested_at: u64,
    pub oracle_signatures: Vec<OracleSignature>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingRebate {
    pub id: u64,
    pub sla_id: u64,
    pub client: Address,
    pub breach_units: u32,
    pub observed_value: i64,
    pub nonce: u64,
    pub rebate: i128,
    pub payout: i128,
    pub fee: i128,
    pub proposed_at: u64,
    pub unlock_at: u64,
    pub status: RebateStatus,
    pub oracle_ids: Vec<u64>,
    pub reason_hash: BytesN<32>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlaSummary {
    pub id: u64,
    pub provider: Address,
    pub client: Address,
    pub status: SlaStatus,
    pub collateral: i128,
    pub rebated: i128,
    pub pending_rebated: i128,
    pub available_collateral: i128,
    pub yield_shares: i128,
    pub active_disputes: u32,
    pub quorum: u32,
    pub start_time: u64,
    pub end_time: u64,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    NextSlaId,
    Sla(u64),
    NextRebateId,
    PendingRebate(u64),
}
