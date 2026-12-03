//! The mainnet rehearsal, end to end on the mainnet fork. It replays the mock deployment that
//! `NETWORK=mainnet-rehearsal npm run mirror -- --dry-run` produced (felts copied below), then
//! runs the rehearsal on it with a 600s timelock and an arbitrary account as the multisig:
//! readiness op, the 7-call handover, the old owner refused, pause and unpause, a change refused
//! before the delay and executed after it, and the readiness op cancelled. Solv's real adapter
//! and token are checked untouched at the end. Regenerate the felts after changing mirror.ts.

use openzeppelin_access::accesscontrol::DEFAULT_ADMIN_ROLE;
use openzeppelin_interfaces::accesscontrol::{
    IAccessControlDispatcher, IAccessControlDispatcherTrait,
};
use openzeppelin_interfaces::ownable::{IOwnableDispatcher, IOwnableDispatcherTrait};
use openzeppelin_interfaces::pausable::{IPausableDispatcher, IPausableDispatcherTrait};
use openzeppelin_interfaces::timelock::{
    TimelockABIDispatcherTrait, TimelockABISafeDispatcher, TimelockABISafeDispatcherTrait,
};
use snforge_std::start_cheat_block_timestamp_global;
use starknet::account::Call;
use starknet::syscalls::call_contract_syscall;
use starknet::{ContractAddress, SyscallResultTrait, get_block_timestamp};
use crate::common::{
    IStarkGateRolesDispatcher, IStarkGateRolesDispatcherTrait, as_caller,
    assert_adapter_admin_calls_rejected, deploy_timelock_with, set_rate_limits_call,
};
use crate::layerzero::{
    Bytes32, IEndpointDispatcher, IEndpointDispatcherTrait, ILayerZeroReceiverSafeDispatcher,
    ILayerZeroReceiverSafeDispatcherTrait, IOAppDispatcher, IOAppDispatcherTrait,
    IOFTMintBurnAdapterDispatcher, IOFTMintBurnAdapterDispatcherTrait, IRateLimiterDispatcher,
    IRateLimiterDispatcherTrait, Origin, PAUSE_MANAGER_ROLE, RateLimitConfig, RateLimitDirection,
    encode_oft_message,
};

// Solv's real contracts, which the rehearsal must leave alone.
const SOLV_ADAPTER: ContractAddress =
    0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9
    .try_into()
    .unwrap();
const SOLV_TOKEN: ContractAddress =
    0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68
    .try_into()
    .unwrap();
const SOLV_OWNER: ContractAddress =
    0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c
    .try_into()
    .unwrap();
const ENDPOINT: ContractAddress = 0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68
    .try_into()
    .unwrap();
const UDC: ContractAddress = 0x02ceed65a4bd731034c01113685c831b01c15d7d432f71afb1cf1634b53a2125
    .try_into()
    .unwrap();

// The dry run's placeholder accounts and the mock it computes for them (run 1).
const DEPLOYER: ContractAddress = 'MIRROR_DEPLOYER'.try_into().unwrap();
const OWNER: ContractAddress = 'MIRROR_OWNER'.try_into().unwrap();
const MOCK_ADAPTER: ContractAddress =
    0x309e290e9e433c91f90e4c3e2aedd58c15f406b124ace1e593d307c4d623760
    .try_into()
    .unwrap();
const MOCK_TOKEN: ContractAddress =
    0x694dc8e9f6cea9092e14b20dca745138db75fa55645efe5fabcf71dc0282bbc
    .try_into()
    .unwrap();

/// Any account stands in for the multisig: on chain, a Fordefi vault is one ordinary account.
const VAULT: ContractAddress = 'FORDEFI_VAULT'.try_into().unwrap();
const REHEARSAL_DELAY: u64 = 600;
const READINESS_SALT: felt252 = 'SOLV_READINESS';
const ETHEREUM_EID: u32 = 30101;
const FIVE_BTC: u128 = 5_000_000_000_000_000_000;
const TEN_BTC: u128 = 10_000_000_000_000_000_000;

fn deployer_calls(to: ContractAddress, entrypoint: felt252, calldata: Array<felt252>) {
    as_caller(to, DEPLOYER);
    call_contract_syscall(to, entrypoint, calldata.span()).unwrap_syscall();
}

/// scripts/out/mirror.dry-run.json, one transaction from the deployer.
fn deploy_mock() {
    let deployer = 'MIRROR_DEPLOYER';
    let owner = 'MIRROR_OWNER';
    let token = 0x694dc8e9f6cea9092e14b20dca745138db75fa55645efe5fabcf71dc0282bbc;
    let adapter = MOCK_ADAPTER;
    deployer_calls(
        UDC,
        selector!("deploy_contract"),
        array![
            0x5ffbcfeb50d200a0677c48a129a11245a3fc519d1d98d76882d1c9a1b19c6ed,
            0x534f4c565f4d4f434b5f544f4b454e5f4d4e525f31, 0x0, 0x9,
            0x54696d656c6f636b2052656865617273616c204d6f636b, 0x746c4d4f434b, 0x12, 0x0, 0x0,
            deployer, deployer, deployer, 0x0,
        ],
    );
    deployer_calls(
        UDC,
        selector!("deploy_contract"),
        array![
            0x7c02e3797d2c7b848fa94820ffb335617820d2c44d82d6b8cf71c71fbe7dd6e,
            0x534f4c565f4d4f434b5f414441505445525f4d4e525f31, 0x0, 0x6, token, token,
            0x524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68, deployer,
            0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d, 0x8,
        ],
    );
    deployer_calls(
        adapter,
        selector!("set_rate_limits"),
        array![0x1, 0x7595, 0x4563918244f40000, 0x15180, 0x0],
    );
    deployer_calls(adapter, selector!("set_rate_limits_enabled"), array![0x1, 0x0]);
    deployer_calls(adapter, selector!("grant_role"), array![0x0, owner]);
    deployer_calls(adapter, selector!("set_delegate"), array![owner]);
    deployer_calls(adapter, selector!("transfer_ownership"), array![owner]);
    deployer_calls(adapter, selector!("renounce_role"), array![0x0, deployer]);
    deployer_calls(
        token.try_into().unwrap(), selector!("register_governance_admin"), array![owner],
    );
    deployer_calls(
        token.try_into().unwrap(), selector!("remove_governance_admin"), array![deployer],
    );
}

/// Who holds the mock's four seats.
fn assert_seats(holder: ContractAddress, former: ContractAddress) {
    let access = IAccessControlDispatcher { contract_address: MOCK_ADAPTER };
    let roles = IStarkGateRolesDispatcher { contract_address: MOCK_TOKEN };
    assert_eq!(IOwnableDispatcher { contract_address: MOCK_ADAPTER }.owner(), holder);
    assert!(access.has_role(DEFAULT_ADMIN_ROLE, holder));
    assert!(!access.has_role(DEFAULT_ADMIN_ROLE, former));
    assert_eq!(
        IEndpointDispatcher { contract_address: ENDPOINT }.get_delegate(MOCK_ADAPTER), holder
    );
    assert!(roles.is_governance_admin(holder));
    assert!(!roles.is_governance_admin(former));
}

fn readiness_call(timelock: ContractAddress) -> Call {
    Call { to: timelock, selector: selector!("get_min_delay"), calldata: array![].span() }
}

/// The handover the mock's owner signs: migration.json's 7 calls, in order.
fn hand_over(timelock: ContractAddress) {
    let access = IAccessControlDispatcher { contract_address: MOCK_ADAPTER };
    let roles = IStarkGateRolesDispatcher { contract_address: MOCK_TOKEN };
    as_caller(MOCK_ADAPTER, OWNER);
    access.grant_role(DEFAULT_ADMIN_ROLE, timelock);
    as_caller(MOCK_ADAPTER, OWNER);
    access.grant_role(PAUSE_MANAGER_ROLE, VAULT);
    as_caller(MOCK_ADAPTER, OWNER);
    IOAppDispatcher { contract_address: MOCK_ADAPTER }.set_delegate(timelock);
    as_caller(MOCK_ADAPTER, OWNER);
    IOwnableDispatcher { contract_address: MOCK_ADAPTER }.transfer_ownership(timelock);
    as_caller(MOCK_ADAPTER, OWNER);
    access.renounce_role(DEFAULT_ADMIN_ROLE, OWNER);
    as_caller(MOCK_TOKEN, OWNER);
    roles.register_governance_admin(timelock);
    as_caller(MOCK_TOKEN, OWNER);
    roles.remove_governance_admin(OWNER);
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_mock_matches_solv_setup_and_cannot_bridge() {
    deploy_mock();
    assert_seats(OWNER, DEPLOYER);
    assert_eq!(
        IOFTMintBurnAdapterDispatcher { contract_address: MOCK_ADAPTER }.get_minter_burner(),
        MOCK_TOKEN,
    );

    // Mainnet's limits, read from Solv's adapter on the same fork.
    let mock = IRateLimiterDispatcher { contract_address: MOCK_ADAPTER };
    let solv = IRateLimiterDispatcher { contract_address: SOLV_ADAPTER };
    let limit = mock.get_outbound_rate_limit(ETHEREUM_EID);
    assert_eq!(limit.limit, FIVE_BTC);
    assert_eq!(limit.limit, solv.get_outbound_rate_limit(ETHEREUM_EID).limit);
    assert_eq!(limit.window, solv.get_outbound_rate_limit(ETHEREUM_EID).window);
    assert_eq!(mock.get_rate_limit_enabled(), solv.get_rate_limit_enabled());

    // No peers: a message from Solv's Ethereum peer, delivered by the endpoint, is refused.
    let oapp = IOAppDispatcher { contract_address: MOCK_ADAPTER };
    assert_eq!(oapp.get_peer(ETHEREUM_EID), Bytes32 { value: 0 });
    let ethereum_peer = IOAppDispatcher { contract_address: SOLV_ADAPTER }.get_peer(ETHEREUM_EID);
    as_caller(MOCK_ADAPTER, ENDPOINT);
    let receiver = ILayerZeroReceiverSafeDispatcher { contract_address: MOCK_ADAPTER };
    let origin = Origin { src_eid: ETHEREUM_EID, sender: ethereum_peer, nonce: 1 };
    let message = encode_oft_message(VAULT, 100_000);
    assert!(
        receiver
            .lz_receive(origin, Bytes32 { value: 1 }, message, VAULT, Default::default(), 0)
            .is_err(),
    );
}

#[test]
#[fork("MAINNET")]
#[feature("safe_dispatcher")]
fn test_rehearsal_runs_end_to_end_with_a_600s_timelock() {
    deploy_mock();
    let timelock = deploy_timelock_with(REHEARSAL_DELAY, VAULT);
    let tl = timelock.contract_address;
    let safe_timelock = TimelockABISafeDispatcher { contract_address: tl };
    assert_eq!(timelock.get_min_delay(), REHEARSAL_DELAY);

    // The vault schedules the readiness op.
    let readiness = readiness_call(tl);
    as_caller(tl, VAULT);
    timelock.schedule(readiness, 0, READINESS_SALT, REHEARSAL_DELAY);
    let readiness_id = timelock.hash_operation(readiness, 0, READINESS_SALT);
    assert!(timelock.is_operation_pending(readiness_id));

    // The mock's owner signs the handover; every seat moves, and the owner keeps none.
    hand_over(tl);
    assert_seats(tl, OWNER);
    assert!(
        IAccessControlDispatcher { contract_address: MOCK_ADAPTER }
            .has_role(PAUSE_MANAGER_ROLE, VAULT),
    );
    assert_adapter_admin_calls_rejected(MOCK_ADAPTER, OWNER);
    assert_adapter_admin_calls_rejected(MOCK_ADAPTER, VAULT);

    // Pause and unpause, instant, from the vault.
    let adapter = IOFTMintBurnAdapterDispatcher { contract_address: MOCK_ADAPTER };
    let pausable = IPausableDispatcher { contract_address: MOCK_ADAPTER };
    as_caller(MOCK_ADAPTER, VAULT);
    adapter.pause();
    assert!(pausable.is_paused());
    as_caller(MOCK_ADAPTER, VAULT);
    adapter.unpause();
    assert!(!pausable.is_paused());

    // ops/examples/raise-ethereum-outbound-limit.json: refused before 600s, done after.
    let raise = set_rate_limits_call(
        MOCK_ADAPTER,
        array![RateLimitConfig { dst_eid: ETHEREUM_EID, limit: TEN_BTC, window: 86400 }],
        RateLimitDirection::Outbound,
    );
    as_caller(tl, VAULT);
    timelock.schedule(raise, 0, 0, REHEARSAL_DELAY);
    let ready_at = get_block_timestamp() + REHEARSAL_DELAY;
    start_cheat_block_timestamp_global(ready_at - 1);
    as_caller(tl, VAULT);
    let err = safe_timelock.execute(raise, 0, 0).unwrap_err();
    assert_eq!(*err.at(0), 'Timelock: expected Ready op');
    start_cheat_block_timestamp_global(ready_at);
    as_caller(tl, VAULT);
    timelock.execute(raise, 0, 0);
    let limits = IRateLimiterDispatcher { contract_address: MOCK_ADAPTER };
    assert_eq!(limits.get_outbound_rate_limit(ETHEREUM_EID).limit, TEN_BTC);
    assert!(timelock.is_operation_done(timelock.hash_operation(raise, 0, 0)));

    // The vault cancels the readiness op, which never ran.
    as_caller(tl, VAULT);
    timelock.cancel(readiness_id);
    assert!(!timelock.is_operation(readiness_id));
    assert_seats(tl, OWNER);

    // Solv's real adapter and token: untouched.
    assert_eq!(IOwnableDispatcher { contract_address: SOLV_ADAPTER }.owner(), SOLV_OWNER);
    assert_eq!(
        IEndpointDispatcher { contract_address: ENDPOINT }.get_delegate(SOLV_ADAPTER), SOLV_OWNER,
    );
    assert!(
        IStarkGateRolesDispatcher { contract_address: SOLV_TOKEN }.is_governance_admin(SOLV_OWNER)
    );
    assert_eq!(
        IRateLimiterDispatcher { contract_address: SOLV_ADAPTER }
            .get_outbound_rate_limit(ETHEREUM_EID)
            .limit,
        FIVE_BTC,
    );
}
