use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SlaError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidFeeBps = 3,
    InvalidAmount = 4,
    InvalidSchedule = 5,
    InvalidRebateRate = 6,
    SlaNotFound = 7,
    SlaNotActive = 8,
    InvalidBreachUnits = 9,
    InvalidNonce = 10,
    OutsideSlaWindow = 11,
    ReportingWindowOpen = 12,
    OracleInactive = 13,
    ContractPaused = 14,
    CollateralExhausted = 15,
    FutureAttestation = 16,
    ThresholdNotBreached = 17,
    SlaAlreadyStarted = 18,
    Unauthorized = 19,
    InvalidQuorum = 20,
    InsufficientQuorum = 21,
    DuplicateOracle = 22,
    OracleNotAuthorizedForSla = 23,
    PendingRebatesExist = 24,
    RebateNotFound = 25,
    RebateNotPending = 26,
    DisputeWindowActive = 27,
    DisputeWindowClosed = 28,
    RebateNotDisputed = 29,
}
