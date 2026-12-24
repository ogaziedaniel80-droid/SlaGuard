use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum OracleError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    OracleNotFound = 3,
    Unauthorized = 4,
    InvalidAmount = 5,
    StakingNotConfigured = 6,
    InsufficientStake = 7,
}
