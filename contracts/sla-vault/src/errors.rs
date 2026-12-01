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
}
