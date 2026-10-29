//! Runs the migration against Solv's real contracts on a mainnet fork (block pinned in
//! Scarb.toml, before any migration), impersonating the current owner. LayerZero's contracts are
//! the classes Solv deployed; `crate::layerzero` declares the parts the tests call.

use openzeppelin_access::accesscontrol::DEFAULT_ADMIN_ROLE;
use openzeppelin_interfaces::accesscontrol::{
    IAccessControlDispatcher, IAccessControlDispatcherTrait,
};
use openzeppelin_interfaces::erc20::{IERC20Dispatcher, IERC20DispatcherTrait};
use openzeppelin_interfaces::ownable::{IOwnableDispatcher, IOwnableDispatcherTrait};
use openzeppelin_interfaces::pausable::{IPausableDispatcher, IPausableDispatcherTrait};
use openzeppelin_interfaces::timelock::{
    TimelockABIDispatcher, TimelockABIDispatcherTrait, TimelockABISafeDispatcher,
    TimelockABISafeDispatcherTrait,
};
use snforge_std::start_cheat_block_timestamp_global;
use solv_timelock::constants::SOLV_MIN_DELAY;
use starknet::account::Call;
use starknet::{ContractAddress, get_block_timestamp};
use crate::common::{
    GOVERNANCE_ADMIN, IStarkGateRolesDispatcher, IStarkGateRolesDispatcherTrait,
    IStarkGateRolesSafeDispatcher, IStarkGateRolesSafeDispatcherTrait, MULTISIG, STRANGER,
    as_caller, assert_adapter_admin_calls_rejected, deploy_timelock, migrate_adapter, migrate_token,
    schedule, schedule_and_execute, set_rate_limits_call,
};
use crate::layerzero::{
    Bytes32, FEE_MANAGER_ROLE, IEndpointDispatcher, IEndpointDispatcherTrait,
    IEndpointSafeDispatcher, IEndpointSafeDispatcherTrait, ILayerZeroReceiverSafeDispatcher,
    ILayerZeroReceiverSafeDispatcherTrait, IOAppDispatcher, IOAppDispatcherTrait, IOFTDispatcher,
    IOFTDispatcherTrait, IOFTMintBurnAdapterDispatcher, IOFTMintBurnAdapterDispatcherTrait,
    IOFTMintBurnAdapterSafeDispatcher, IOFTMintBurnAdapterSafeDispatcherTrait,
    IRateLimiterDispatcher, IRateLimiterDispatcherTrait, Origin, PAUSE_MANAGER_ROLE,
    RATE_LIMITER_MANAGER_ROLE, RateLimitConfig, RateLimitDirection, UPGRADE_MANAGER_ROLE,
    encode_oft_message,
};

// Solv's SolvBTC deployment on Starknet mainnet.
const ADAPTER: ContractAddress = 0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9
    .try_into()
    .unwrap();
const TOKEN: ContractAddress = 0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68
    .try_into()
    .unwrap();
const ENDPOINT: ContractAddress = 0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68
    .try_into()
    .unwrap();
/// Current owner, admin, LZ delegate and token governance admin (Argent account, no guardian).
const OWNER: ContractAddress = 0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c
    .try_into()
    .unwrap();
const ETHEREUM_EID: u32 = 30101;
const USER: ContractAddress = 'SOLVBTC_USER'.try_into().unwrap();

fn migrate() -> TimelockABIDispatcher {
    let timelock = deploy_timelock();
    migrate_adapter(ADAPTER, OWNER, timelock.contract_address);
    migrate_token(TOKEN, OWNER, timelock.contract_address);
    timelock
}

#[test]
#[fork("MAINNET")]
fn test_starting_state_matches_research() {
    let access = IAccessControlDispatcher { contract_address: ADAPTER };
    let roles = IStarkGateRolesDispatcher { contract_address: TOKEN };

    assert_eq!(IOwnableDispatcher { contract_address: ADAPTER }.owner(), OWNER);
    assert!(access.has_role(DEFAULT_ADMIN_ROLE, OWNER));
    assert_eq!(IEndpointDispatcher { contract_address: ENDPOINT }.get_delegate(ADAPTER), OWNER);
    assert!(roles.is_governance_admin(OWNER));
    assert_eq!(
        IOFTMintBurnAdapterDispatcher { contract_address: ADAPTER }.get_minter_burner(), TOKEN,
    );
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_control_owner_can_act_before_migration() {
    // Same calls the lockout tests expect to fail, made before the migration. They succeed, so
    // the lockout tests are measuring the migration and not some other revert.
    let adapter = IOFTMintBurnAdapterSafeDispatcher { contract_address: ADAPTER };
    as_caller(ADAPTER, OWNER);
    adapter.set_rate_limits(array![], RateLimitDirection::Outbound).unwrap();

    let endpoint = IEndpointSafeDispatcher { contract_address: ENDPOINT };
    as_caller(ENDPOINT, OWNER);
    endpoint.set_send_library(ADAPTER, ETHEREUM_EID, 0.try_into().unwrap()).unwrap();

    let roles = IStarkGateRolesSafeDispatcher { contract_address: TOKEN };
    as_caller(TOKEN, OWNER);
    roles.register_upgrade_governor(OWNER).unwrap();
}

#[test]
#[fork("MAINNET")]
fn test_migration_moves_every_seat_to_the_timelock() {
    let timelock = migrate().contract_address;
    let access = IAccessControlDispatcher { contract_address: ADAPTER };
    let roles = IStarkGateRolesDispatcher { contract_address: TOKEN };

    // Adapter
    assert_eq!(IOwnableDispatcher { contract_address: ADAPTER }.owner(), timelock);
    assert!(access.has_role(DEFAULT_ADMIN_ROLE, timelock));
    assert!(!access.has_role(DEFAULT_ADMIN_ROLE, OWNER));
    assert!(access.has_role(PAUSE_MANAGER_ROLE, MULTISIG));
    for role in array![RATE_LIMITER_MANAGER_ROLE, FEE_MANAGER_ROLE, UPGRADE_MANAGER_ROLE] {
        assert!(!access.has_role(role, OWNER));
        assert!(!access.has_role(role, MULTISIG));
    }

    // LayerZero endpoint
    assert_eq!(IEndpointDispatcher { contract_address: ENDPOINT }.get_delegate(ADAPTER), timelock,);

    // Token
    assert!(roles.is_governance_admin(timelock));
    assert!(!roles.is_governance_admin(OWNER));
    assert!(!roles.is_upgrade_governor(OWNER));
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_old_owner_is_locked_out_everywhere() {
    migrate();

    assert_adapter_admin_calls_rejected(ADAPTER, OWNER);

    // LayerZero endpoint config for the adapter (libraries, DVNs)
    let endpoint = IEndpointSafeDispatcher { contract_address: ENDPOINT };
    as_caller(ENDPOINT, OWNER);
    assert!(endpoint.set_send_library(ADAPTER, ETHEREUM_EID, 0.try_into().unwrap()).is_err());

    // Token upgrade path
    let roles = IStarkGateRolesSafeDispatcher { contract_address: TOKEN };
    as_caller(TOKEN, OWNER);
    assert!(roles.register_upgrade_governor(OWNER).is_err());
    as_caller(TOKEN, OWNER);
    assert!(roles.register_governance_admin(OWNER).is_err());
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_multisig_cannot_skip_the_delay() {
    migrate();
    assert_adapter_admin_calls_rejected(ADAPTER, MULTISIG);

    let roles = IStarkGateRolesSafeDispatcher { contract_address: TOKEN };
    as_caller(TOKEN, MULTISIG);
    assert!(roles.register_upgrade_governor(MULTISIG).is_err());
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_rate_limit_change_takes_effect_only_after_72h() {
    let timelock = migrate();
    let safe_timelock = TimelockABISafeDispatcher { contract_address: timelock.contract_address };
    let rate_limiter = IRateLimiterDispatcher { contract_address: ADAPTER };
    let before = rate_limiter.get_outbound_rate_limit(ETHEREUM_EID);

    let ten_btc: u128 = 10_000_000_000_000_000_000;
    let call = set_rate_limits_call(
        ADAPTER,
        array![RateLimitConfig { dst_eid: ETHEREUM_EID, limit: ten_btc, window: 86400 }],
        RateLimitDirection::Outbound,
    );
    let ready_at = schedule(timelock, call, 0);
    assert_eq!(ready_at, get_block_timestamp() + 259200);

    // One second early: rejected, and the live limit is unchanged.
    start_cheat_block_timestamp_global(ready_at - 1);
    as_caller(timelock.contract_address, MULTISIG);
    let err = safe_timelock.execute(call, 0, 0).unwrap_err();
    assert_eq!(*err.at(0), 'Timelock: expected Ready op');
    assert_eq!(rate_limiter.get_outbound_rate_limit(ETHEREUM_EID).limit, before.limit);

    start_cheat_block_timestamp_global(ready_at);
    as_caller(timelock.contract_address, MULTISIG);
    safe_timelock.execute(call, 0, 0).unwrap();
    let after = rate_limiter.get_outbound_rate_limit(ETHEREUM_EID);
    assert_eq!(after.limit, ten_btc);
    assert_eq!(after.window, 86400);
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_cannot_schedule_with_less_than_72h() {
    let timelock = migrate();
    let safe_timelock = TimelockABISafeDispatcher { contract_address: timelock.contract_address };
    let call = set_rate_limits_call(ADAPTER, array![], RateLimitDirection::Outbound);

    as_caller(timelock.contract_address, MULTISIG);
    let err = safe_timelock.schedule(call, 0, 0, SOLV_MIN_DELAY - 1).unwrap_err();
    assert_eq!(*err.at(0), 'Timelock: insufficient delay');
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_cancelled_change_never_executes() {
    let timelock = migrate();
    let safe_timelock = TimelockABISafeDispatcher { contract_address: timelock.contract_address };
    let call = set_rate_limits_call(ADAPTER, array![], RateLimitDirection::Outbound);
    let ready_at = schedule(timelock, call, 0);
    let id = timelock.hash_operation(call, 0, 0);

    as_caller(timelock.contract_address, MULTISIG);
    timelock.cancel(id);
    assert!(!timelock.is_operation(id));

    start_cheat_block_timestamp_global(ready_at);
    as_caller(timelock.contract_address, MULTISIG);
    assert!(safe_timelock.execute(call, 0, 0).is_err());
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_strangers_cannot_schedule_cancel_or_execute() {
    let timelock = migrate();
    let safe_timelock = TimelockABISafeDispatcher { contract_address: timelock.contract_address };
    let call = set_rate_limits_call(ADAPTER, array![], RateLimitDirection::Outbound);

    as_caller(timelock.contract_address, STRANGER);
    assert!(safe_timelock.schedule(call, 0, 0, SOLV_MIN_DELAY).is_err());

    let ready_at = schedule(timelock, call, 0);
    start_cheat_block_timestamp_global(ready_at);
    as_caller(timelock.contract_address, STRANGER);
    assert!(safe_timelock.execute(call, 0, 0).is_err());
    as_caller(timelock.contract_address, STRANGER);
    assert!(safe_timelock.cancel(timelock.hash_operation(call, 0, 0)).is_err());
}

#[test]
#[fork("MAINNET")]
fn test_endpoint_config_changes_go_through_the_timelock() {
    let timelock = migrate();
    let endpoint = IEndpointDispatcher { contract_address: ENDPOINT };
    assert!(!endpoint.is_default_send_library(ADAPTER, ETHEREUM_EID));

    let mut calldata = array![];
    ADAPTER.serialize(ref calldata);
    ETHEREUM_EID.serialize(ref calldata);
    0.serialize(ref calldata); // DEFAULT_LIB
    let call = Call {
        to: ENDPOINT, selector: selector!("set_send_library"), calldata: calldata.span(),
    };
    schedule_and_execute(timelock, call, 0);

    assert!(endpoint.is_default_send_library(ADAPTER, ETHEREUM_EID));
}

#[test]
#[fork("MAINNET")]
fn test_token_upgrade_governor_can_only_be_added_through_the_timelock() {
    let timelock = migrate();
    let roles = IStarkGateRolesDispatcher { contract_address: TOKEN };

    // The upgrade governor must be the timelock itself: the token's upgrade delay is 0, so any
    // other holder could replace the token without waiting.
    let mut calldata = array![];
    timelock.contract_address.serialize(ref calldata);
    let call = Call {
        to: TOKEN, selector: selector!("register_upgrade_governor"), calldata: calldata.span(),
    };
    schedule_and_execute(timelock, call, 0);

    assert!(roles.is_upgrade_governor(timelock.contract_address));
    assert!(!roles.is_upgrade_governor(MULTISIG));
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_token_governance_admin_cannot_renounce_itself() {
    // Why the migration uses `remove_governance_admin(owner)` rather than `renounce`.
    let roles = IStarkGateRolesSafeDispatcher { contract_address: TOKEN };
    as_caller(TOKEN, OWNER);
    assert!(roles.renounce(GOVERNANCE_ADMIN).is_err());
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_multisig_pauses_instantly_and_bridging_still_works() {
    migrate();
    let pausable = IPausableDispatcher { contract_address: ADAPTER };
    let adapter = IOFTMintBurnAdapterDispatcher { contract_address: ADAPTER };
    let receiver = ILayerZeroReceiverSafeDispatcher { contract_address: ADAPTER };
    let token = IERC20Dispatcher { contract_address: TOKEN };

    // A SolvBTC transfer arriving from Ethereum, delivered by the endpoint.
    let amount_sd: u64 = 100_000;
    let amount_ld: u256 = amount_sd.into()
        * IOFTDispatcher { contract_address: ADAPTER }.decimal_conversion_rate();
    let ethereum_peer = IOAppDispatcher { contract_address: ADAPTER }.get_peer(ETHEREUM_EID);
    let message = encode_oft_message(USER, amount_sd);
    let guid = Bytes32 { value: 1 };

    // Paused by the multisig with no delay: inbound transfers stop.
    as_caller(ADAPTER, MULTISIG);
    adapter.pause();
    assert!(pausable.is_paused());
    as_caller(ADAPTER, ENDPOINT);
    assert!(
        receiver
            .lz_receive(
                Origin { src_eid: ETHEREUM_EID, sender: ethereum_peer, nonce: 1 },
                guid,
                message.clone(),
                STRANGER,
                Default::default(),
                0,
            )
            .is_err(),
    );

    // Unpaused: the same transfer mints to the user as before the migration.
    as_caller(ADAPTER, MULTISIG);
    adapter.unpause();
    as_caller(ADAPTER, ENDPOINT);
    let origin = Origin { src_eid: ETHEREUM_EID, sender: ethereum_peer, nonce: 1 };
    receiver.lz_receive(origin, guid, message, STRANGER, Default::default(), 0).unwrap();
    assert_eq!(token.balance_of(USER), amount_ld);
}

#[test]
#[fork("MAINNET")]
fn test_adapter_upgrade_goes_through_the_timelock() {
    let timelock = migrate();
    // Re-applies the deployed class: proves the timelock holds the upgrade right without
    // changing the code.
    let deployed_class = starknet::syscalls::get_class_hash_at_syscall(ADAPTER).unwrap();
    let call = Call {
        to: ADAPTER, selector: selector!("upgrade"), calldata: array![deployed_class.into()].span(),
    };
    schedule_and_execute(timelock, call, 0);
    assert_eq!(starknet::syscalls::get_class_hash_at_syscall(ADAPTER).unwrap(), deployed_class);
}

#[test]
#[fork("MAINNET")]
fn test_ownership_can_be_handed_back_through_the_timelock() {
    let timelock = migrate();
    let call = Call {
        to: ADAPTER,
        selector: selector!("transfer_ownership"),
        calldata: array![OWNER.into()].span(),
    };
    schedule_and_execute(timelock, call, 0);
    assert_eq!(IOwnableDispatcher { contract_address: ADAPTER }.owner(), OWNER);
}
