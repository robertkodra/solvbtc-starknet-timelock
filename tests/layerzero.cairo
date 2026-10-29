//! The parts of LayerZero's Starknet contracts the tests call, restated to match the ABI of the
//! classes Solv deployed (adapter class 0x07c02e37…). LayerZero's packages pin OpenZeppelin
//! 2.0.0, which can't share a build with the timelock's OpenZeppelin 4.x, so they are not
//! compiled here; the fork tests run against the deployed classes instead.

use starknet::{ClassHash, ContractAddress};

/// Role ids of `OFTMintBurnAdapter` (`oft_mint_burn::constants`).
pub const RATE_LIMITER_MANAGER_ROLE: felt252 = 'RATE_LIMITER_MANAGER_ROLE';
pub const FEE_MANAGER_ROLE: felt252 = 'FEE_MANAGER_ROLE';
pub const UPGRADE_MANAGER_ROLE: felt252 = 'UPGRADE_MANAGER_ROLE';
pub const PAUSE_MANAGER_ROLE: felt252 = 'PAUSE_MANAGER_ROLE';

/// `lz_utils::bytes::Bytes32`.
#[derive(Drop, Serde, Copy, Debug, PartialEq)]
pub struct Bytes32 {
    pub value: u256,
}

/// `layerzero::common::structs::packet::Origin`.
#[derive(Drop, Serde, Copy, Debug, PartialEq)]
pub struct Origin {
    pub src_eid: u32,
    pub sender: Bytes32,
    pub nonce: u64,
}

/// `layerzero::oapps::common::rate_limiter::structs`.
#[derive(Drop, Serde, Copy, Debug, PartialEq)]
pub struct RateLimitConfig {
    pub dst_eid: u32,
    pub limit: u128,
    pub window: u64,
}

#[derive(Drop, Serde, Copy, Debug, PartialEq)]
pub enum RateLimitDirection {
    Outbound,
    Inbound,
}

#[derive(Drop, Serde, Copy, Debug, PartialEq)]
pub struct RateLimitEnabled {
    pub is_outbound_enabled: bool,
    pub is_inbound_enabled: bool,
}

#[derive(Drop, Serde, Copy, Debug, PartialEq)]
pub struct RateLimit {
    pub amount_in_flight: u128,
    pub last_updated: u64,
    pub limit: u128,
    pub window: u64,
}

/// `layerzero::oapps::common::oapp_options_type_3::structs::EnforcedOptionParam`.
#[derive(Drop, Serde, Debug, PartialEq)]
pub struct EnforcedOptionParam {
    pub eid: u32,
    pub msg_type: u16,
    pub options: ByteArray,
}

/// Admin functions of `OFTMintBurnAdapter` (`oft_mint_burn::interface`).
#[starknet::interface]
pub trait IOFTMintBurnAdapter<TState> {
    fn fee_balance(self: @TState) -> u256;
    fn get_minter_burner(self: @TState) -> ContractAddress;
    fn set_rate_limits(
        ref self: TState, rate_limits: Array<RateLimitConfig>, direction: RateLimitDirection,
    );
    fn set_rate_limits_enabled(ref self: TState, enabled: RateLimitEnabled);
    fn reset_rate_limits(ref self: TState, eids: Array<u32>);
    fn withdraw_fees(ref self: TState, to: ContractAddress);
    fn upgrade(ref self: TState, new_class_hash: ClassHash);
    fn upgrade_and_call(
        ref self: TState, new_class_hash: ClassHash, selector: felt252, calldata: Span<felt252>,
    ) -> Span<felt252>;
    fn pause(ref self: TState);
    fn unpause(ref self: TState);
}

/// `layerzero::oapps::oapp::interface::IOApp`.
#[starknet::interface]
pub trait IOApp<TState> {
    fn set_peer(ref self: TState, eid: u32, peer: Bytes32);
    fn get_peer(self: @TState, eid: u32) -> Bytes32;
    fn set_delegate(ref self: TState, delegate: ContractAddress);
}

/// `layerzero::oapps::oft::interface::IOFT` (the parts used here).
#[starknet::interface]
pub trait IOFT<TState> {
    fn decimal_conversion_rate(self: @TState) -> u256;
    fn set_msg_inspector(ref self: TState, msg_inspector: ContractAddress);
}

/// `layerzero::oapps::common::fee::interface::IFee` (setters).
#[starknet::interface]
pub trait IFee<TState> {
    fn set_default_fee_bps(ref self: TState, fee_bps: u16);
    fn set_fee_bps(ref self: TState, dst_eid: u32, fee_bps: u16, enabled: bool);
}

/// `layerzero::oapps::common::oapp_options_type_3::interface::IOAppOptionsType3` (setter).
#[starknet::interface]
pub trait IOAppOptionsType3<TState> {
    fn set_enforced_options(ref self: TState, enforced_options: Array<EnforcedOptionParam>);
}

/// `layerzero::oapps::common::rate_limiter::interface::IRateLimiter` (views).
#[starknet::interface]
pub trait IRateLimiter<TState> {
    fn get_outbound_rate_limit(self: @TState, dst_eid: u32) -> RateLimit;
    fn get_inbound_rate_limit(self: @TState, src_eid: u32) -> RateLimit;
    fn get_rate_limit_enabled(self: @TState) -> RateLimitEnabled;
}

/// `layerzero::endpoint::interfaces::layerzero_receiver::ILayerZeroReceiver::lz_receive`.
#[starknet::interface]
pub trait ILayerZeroReceiver<TState> {
    fn lz_receive(
        ref self: TState,
        origin: Origin,
        guid: Bytes32,
        message: ByteArray,
        executor: ContractAddress,
        extra_data: ByteArray,
        value: u256,
    );
}

/// The endpoint functions used here (`IEndpointV2::get_delegate`, `IMessageLibManager`).
#[starknet::interface]
pub trait IEndpoint<TState> {
    fn get_delegate(self: @TState, oapp: ContractAddress) -> ContractAddress;
    fn set_send_library(ref self: TState, oapp: ContractAddress, eid: u32, lib: ContractAddress);
    fn is_default_send_library(self: @TState, oapp: ContractAddress, dst_eid: u32) -> bool;
}

/// `OFTMsgCodec::encode` without a compose message: recipient (32 bytes) then the amount in
/// shared decimals (8 bytes), both big-endian.
pub fn encode_oft_message(to: ContractAddress, amount_sd: u64) -> ByteArray {
    let to: u256 = Into::<felt252, u256>::into(to.into());
    let mut message: ByteArray = Default::default();
    message.append_word(to.high.into(), 16);
    message.append_word(to.low.into(), 16);
    message.append_word(amount_sd.into(), 8);
    message
}
