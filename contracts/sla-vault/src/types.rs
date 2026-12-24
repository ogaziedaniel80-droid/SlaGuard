use soroban_sdk::{contractclient, contracttype, Address, BytesN, Env, String};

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
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MetricType {
    CloudUptime = 0,
    FreightDelivery = 1,
    ColdChainTemp = 2,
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
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub admin: Address,
    pub token: Address,
    pub treasury: Address,
    pub oracle_registry: Address,
    pub fee_bps: u32,
    pub domain_id: BytesN<32>,
    pub paused: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlaAgreement {
    pub id: u64,
    pub provider: Address,
    pub client: Address,
    pub oracle_id: u64,
    pub metric_type: MetricType,
    pub threshold_bps: u32,
    pub rebate_bps_per_unit: u32,
    pub collateral: i128,
    pub rebated: i128,
    pub last_nonce: u64,
    pub start_time: u64,
    pub end_time: u64,
    pub status: SlaStatus,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BreachAttestation {
    pub sla_id: u64,
    pub breach_units: u32,
    pub observed_value: i64,
    pub nonce: u64,
    pub attested_at: u64,
    pub signature: BytesN<64>,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    NextSlaId,
    Sla(u64),
}
