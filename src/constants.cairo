/// Minimum delay used on mainnet: 72 hours, the same as Solv's Ethereum `TimelockController`
/// (0xfd4B809AD88db6Ca9dbB295A4B9d23bB0093f497, `getMinDelay() == 259200`).
pub const SOLV_MIN_DELAY: u64 = 72 * 60 * 60;
