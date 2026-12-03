//! Shared helpers: timelock deployment, the migration steps, and timelocked operations.

use openzeppelin_access::accesscontrol::DEFAULT_ADMIN_ROLE;
use openzeppelin_interfaces::accesscontrol::{
    IAccessControlDispatcher, IAccessControlDispatcherTrait, IAccessControlSafeDispatcher,
    IAccessControlSafeDispatcherTrait,
};
use openzeppelin_interfaces::ownable::{
    IOwnableDispatcher, IOwnableDispatcherTrait, IOwnableSafeDispatcher,
    IOwnableSafeDispatcherTrait,
};
use openzeppelin_interfaces::timelock::{TimelockABIDispatcher, TimelockABIDispatcherTrait};
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, cheat_caller_address, declare,
    start_cheat_block_timestamp_global,
};
use solv_timelock::constants::SOLV_MIN_DELAY;
use starknet::account::Call;
use starknet::{ClassHash, ContractAddress, get_block_timestamp};
use crate::layerzero::{
    Bytes32, IFeeSafeDispatcher, IFeeSafeDispatcherTrait, IOAppDispatcher, IOAppDispatcherTrait,
    IOAppOptionsType3SafeDispatcher, IOAppOptionsType3SafeDispatcherTrait, IOAppSafeDispatcher,
    IOAppSafeDispatcherTrait, IOFTMintBurnAdapterSafeDispatcher,
    IOFTMintBurnAdapterSafeDispatcherTrait, IOFTSafeDispatcher, IOFTSafeDispatcherTrait,
    PAUSE_MANAGER_ROLE, RATE_LIMITER_MANAGER_ROLE, RateLimitConfig, RateLimitDirection,
    RateLimitEnabled, UPGRADE_MANAGER_ROLE,
};

/// Placeholder for Solv's Starknet multisig until Solv and LayerZero agree on one. It holds
/// `PROPOSER_ROLE`, `CANCELLER_ROLE` and `EXECUTOR_ROLE` on the timelock and
/// `PAUSE_MANAGER_ROLE` on the adapter.
pub const MULTISIG: ContractAddress = 'SOLV_MULTISIG_PLACEHOLDER'.try_into().unwrap();
pub const STRANGER: ContractAddress = 'STRANGER'.try_into().unwrap();

/// Role ids used by the StarkGate-style SolvBTC token (`sn_keccak("ROLE_...")`).
pub const GOVERNANCE_ADMIN: felt252 =
    0x3711c9d994faf6055172091cb841fd4831aa743e6f3315163b06a122c841846;

/// Role functions of the StarkGate-style SolvBTC token on Starknet (`src::roles_interface`).
#[starknet::interface]
pub trait IStarkGateRoles<TState> {
    fn is_governance_admin(self: @TState, account: ContractAddress) -> bool;
    fn is_upgrade_governor(self: @TState, account: ContractAddress) -> bool;
    fn register_governance_admin(ref self: TState, account: ContractAddress);
    fn remove_governance_admin(ref self: TState, account: ContractAddress);
    fn register_upgrade_governor(ref self: TState, account: ContractAddress);
    fn remove_upgrade_governor(ref self: TState, account: ContractAddress);
    fn renounce(ref self: TState, role: felt252);
}

/// Makes the next call to `target` come from `caller`. Later calls, including any the target
/// makes onwards, keep their real caller.
pub fn as_caller(target: ContractAddress, caller: ContractAddress) {
    cheat_caller_address(target, caller, CheatSpan::TargetCalls(1));
}

/// `(min_delay, proposers: [multisig], executors: [multisig], admin: 0)`, as `npm run deploy`.
fn timelock_constructor_calldata(min_delay: u64, multisig: ContractAddress) -> Array<felt252> {
    let mut calldata = array![];
    min_delay.serialize(ref calldata);
    array![multisig].span().serialize(ref calldata);
    array![multisig].span().serialize(ref calldata);
    let no_admin: ContractAddress = 0.try_into().unwrap();
    no_admin.serialize(ref calldata);
    calldata
}

pub fn deploy_timelock() -> TimelockABIDispatcher {
    deploy_timelock_with(SOLV_MIN_DELAY, MULTISIG)
}

/// A timelock with another delay and multisig, as a rehearsal deploys it.
pub fn deploy_timelock_with(min_delay: u64, multisig: ContractAddress) -> TimelockABIDispatcher {
    let contract = declare("SolvTimelockController").unwrap().contract_class();
    let (address, _) = contract
        .deploy(@timelock_constructor_calldata(min_delay, multisig))
        .unwrap();
    TimelockABIDispatcher { contract_address: address }
}

/// Deploys the timelock at a fixed address, so felts produced for that address can be replayed.
pub fn deploy_timelock_at(address: ContractAddress) -> TimelockABIDispatcher {
    let contract = declare("SolvTimelockController").unwrap().contract_class();
    contract.deploy_at(@timelock_constructor_calldata(SOLV_MIN_DELAY, MULTISIG), address).unwrap();
    TimelockABIDispatcher { contract_address: address }
}

/// The adapter half of the migration, in the order the migration multicall sends it.
pub fn migrate_adapter(
    adapter: ContractAddress, old_owner: ContractAddress, timelock: ContractAddress,
) {
    let access = IAccessControlDispatcher { contract_address: adapter };

    as_caller(adapter, old_owner);
    access.grant_role(DEFAULT_ADMIN_ROLE, timelock);
    as_caller(adapter, old_owner);
    access.grant_role(PAUSE_MANAGER_ROLE, MULTISIG);
    as_caller(adapter, old_owner);
    IOAppDispatcher { contract_address: adapter }.set_delegate(timelock);
    as_caller(adapter, old_owner);
    IOwnableDispatcher { contract_address: adapter }.transfer_ownership(timelock);
    as_caller(adapter, old_owner);
    access.renounce_role(DEFAULT_ADMIN_ROLE, old_owner);
}

/// The token half of the migration: the timelock becomes governance admin and the old owner
/// steps down.
pub fn migrate_token(
    token: ContractAddress, old_owner: ContractAddress, timelock: ContractAddress,
) {
    let roles = IStarkGateRolesDispatcher { contract_address: token };

    as_caller(token, old_owner);
    roles.register_governance_admin(timelock);
    as_caller(token, old_owner);
    roles.remove_governance_admin(old_owner);
}

pub fn set_rate_limits_call(
    adapter: ContractAddress, configs: Array<RateLimitConfig>, direction: RateLimitDirection,
) -> Call {
    let mut calldata = array![];
    configs.serialize(ref calldata);
    direction.serialize(ref calldata);
    Call { to: adapter, selector: selector!("set_rate_limits"), calldata: calldata.span() }
}

/// Schedules `call` from the multisig with the minimum delay and returns the time at which it
/// becomes executable.
pub fn schedule(timelock: TimelockABIDispatcher, call: Call, salt: felt252) -> u64 {
    as_caller(timelock.contract_address, MULTISIG);
    timelock.schedule(call, 0, salt, SOLV_MIN_DELAY);
    get_block_timestamp() + SOLV_MIN_DELAY
}

pub fn execute(timelock: TimelockABIDispatcher, call: Call, salt: felt252) {
    as_caller(timelock.contract_address, MULTISIG);
    timelock.execute(call, 0, salt);
}

/// Schedules `call`, waits out the 72h delay and executes it.
pub fn schedule_and_execute(timelock: TimelockABIDispatcher, call: Call, salt: felt252) {
    let ready_at = schedule(timelock, call, salt);
    start_cheat_block_timestamp_global(ready_at);
    execute(timelock, call, salt);
}

/// Calls every owner/role-gated adapter function as `caller` and asserts each one is rejected.
/// `pause` and `unpause` are left out: the multisig keeps those on purpose.
#[feature("safe_dispatcher")]
pub fn assert_adapter_admin_calls_rejected(adapter: ContractAddress, caller: ContractAddress) {
    let oft_adapter = IOFTMintBurnAdapterSafeDispatcher { contract_address: adapter };
    let oapp = IOAppSafeDispatcher { contract_address: adapter };
    let oft = IOFTSafeDispatcher { contract_address: adapter };
    let fee = IFeeSafeDispatcher { contract_address: adapter };
    let options = IOAppOptionsType3SafeDispatcher { contract_address: adapter };
    let ownable = IOwnableSafeDispatcher { contract_address: adapter };
    let access = IAccessControlSafeDispatcher { contract_address: adapter };
    let peer = Bytes32 { value: 1 };
    let class_hash: ClassHash = 1.try_into().unwrap();

    as_caller(adapter, caller);
    let configs = array![RateLimitConfig { dst_eid: 1, limit: 1, window: 1 }];
    assert!(oft_adapter.set_rate_limits(configs, RateLimitDirection::Outbound).is_err());
    as_caller(adapter, caller);
    let enabled = RateLimitEnabled { is_outbound_enabled: false, is_inbound_enabled: false };
    assert!(oft_adapter.set_rate_limits_enabled(enabled).is_err());
    as_caller(adapter, caller);
    assert!(oft_adapter.reset_rate_limits(array![1]).is_err());
    as_caller(adapter, caller);
    assert!(oft_adapter.withdraw_fees(caller).is_err());
    as_caller(adapter, caller);
    assert!(oft_adapter.upgrade(class_hash).is_err());
    as_caller(adapter, caller);
    assert!(oft_adapter.upgrade_and_call(class_hash, 0, array![].span()).is_err());

    as_caller(adapter, caller);
    assert!(oapp.set_peer(1, peer).is_err());
    as_caller(adapter, caller);
    assert!(oapp.set_delegate(caller).is_err());
    as_caller(adapter, caller);
    assert!(oft.set_msg_inspector(caller).is_err());
    as_caller(adapter, caller);
    assert!(options.set_enforced_options(array![]).is_err());
    as_caller(adapter, caller);
    assert!(fee.set_fee_bps(1, 1, true).is_err());
    as_caller(adapter, caller);
    assert!(fee.set_default_fee_bps(1).is_err());

    as_caller(adapter, caller);
    assert!(ownable.transfer_ownership(caller).is_err());
    as_caller(adapter, caller);
    assert!(ownable.renounce_ownership().is_err());
    as_caller(adapter, caller);
    assert!(access.grant_role(DEFAULT_ADMIN_ROLE, caller).is_err());
    as_caller(adapter, caller);
    assert!(access.grant_role(RATE_LIMITER_MANAGER_ROLE, caller).is_err());
    as_caller(adapter, caller);
    assert!(access.grant_role(UPGRADE_MANAGER_ROLE, caller).is_err());
}
