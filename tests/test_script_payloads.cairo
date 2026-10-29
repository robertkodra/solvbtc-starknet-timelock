//! Replays felts the TypeScript scripts produced (`--dry-run` output in scripts/out/, copied in
//! below) on the mainnet fork. If the scripts and the contracts ever disagree on encoding, role
//! ids or operation ids, these tests fail. Regenerate the felts after changing a script.

use openzeppelin_access::accesscontrol::DEFAULT_ADMIN_ROLE;
use openzeppelin_interfaces::accesscontrol::{
    IAccessControlDispatcher, IAccessControlDispatcherTrait,
};
use openzeppelin_interfaces::ownable::{IOwnableDispatcher, IOwnableDispatcherTrait};
use openzeppelin_interfaces::timelock::TimelockABIDispatcherTrait;
use snforge_std::start_cheat_block_timestamp_global;
use solv_timelock::constants::SOLV_MIN_DELAY;
use starknet::syscalls::call_contract_syscall;
use starknet::{ContractAddress, SyscallResultTrait, get_block_timestamp};
use crate::common::{
    IStarkGateRolesDispatcher, IStarkGateRolesDispatcherTrait, MULTISIG, as_caller,
    assert_adapter_admin_calls_rejected, deploy_timelock, deploy_timelock_at, migrate_adapter,
    migrate_token,
};
use crate::layerzero::{
    IEndpointDispatcher, IEndpointDispatcherTrait, IRateLimiterDispatcher,
    IRateLimiterDispatcherTrait, PAUSE_MANAGER_ROLE,
};

const ADAPTER: ContractAddress = 0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9
    .try_into()
    .unwrap();
const TOKEN: ContractAddress = 0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68
    .try_into()
    .unwrap();
const ENDPOINT: ContractAddress = 0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68
    .try_into()
    .unwrap();
const OWNER: ContractAddress = 0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c
    .try_into()
    .unwrap();
const ETHEREUM_EID: u32 = 30101;
/// The timelock address `npm run migration -- --dry-run` uses when SOLV_TIMELOCK is unset.
const TIMELOCK_PLACEHOLDER: ContractAddress = 'SOLV_TIMELOCK_PLACEHOLDER'.try_into().unwrap();

fn submit(timelock: ContractAddress, entrypoint: felt252, calldata: Array<felt252>) {
    as_caller(timelock, MULTISIG);
    call_contract_syscall(timelock, entrypoint, calldata.span()).unwrap_syscall();
}

/// One call of the owner's multicall, sent as the owner.
fn owner_calls(to: ContractAddress, entrypoint: felt252, calldata: Array<felt252>) {
    as_caller(to, OWNER);
    call_contract_syscall(to, entrypoint, calldata.span()).unwrap_syscall();
}

#[test]
#[fork("MAINNET")]
fn test_migration_payload() {
    let timelock = deploy_timelock_at(TIMELOCK_PLACEHOLDER);

    // npm run migration -- --dry-run (SOLV_TIMELOCK and SOLV_MULTISIG unset)
    let tl = 0x534f4c565f54494d454c4f434b5f504c414345484f4c444552;
    let ms = 0x534f4c565f4d554c54495349475f504c414345484f4c444552;
    let owner = 0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c;
    owner_calls(ADAPTER, selector!("grant_role"), array![0x0, tl]);
    owner_calls(
        ADAPTER, selector!("grant_role"), array![0x50415553455f4d414e414745525f524f4c45, ms],
    );
    owner_calls(ADAPTER, selector!("set_delegate"), array![tl]);
    owner_calls(ADAPTER, selector!("transfer_ownership"), array![tl]);
    owner_calls(ADAPTER, selector!("renounce_role"), array![0x0, owner]);
    owner_calls(TOKEN, selector!("register_governance_admin"), array![tl]);
    owner_calls(TOKEN, selector!("remove_governance_admin"), array![owner]);

    let access = IAccessControlDispatcher { contract_address: ADAPTER };
    let roles = IStarkGateRolesDispatcher { contract_address: TOKEN };
    assert_eq!(IOwnableDispatcher { contract_address: ADAPTER }.owner(), TIMELOCK_PLACEHOLDER);
    assert!(access.has_role(DEFAULT_ADMIN_ROLE, TIMELOCK_PLACEHOLDER));
    assert!(!access.has_role(DEFAULT_ADMIN_ROLE, OWNER));
    assert!(access.has_role(PAUSE_MANAGER_ROLE, MULTISIG));
    assert_eq!(
        IEndpointDispatcher { contract_address: ENDPOINT }.get_delegate(ADAPTER),
        TIMELOCK_PLACEHOLDER,
    );
    assert!(roles.is_governance_admin(TIMELOCK_PLACEHOLDER));
    assert!(!roles.is_governance_admin(OWNER));
    assert_adapter_admin_calls_rejected(ADAPTER, OWNER);
    assert!(timelock.get_min_delay() == SOLV_MIN_DELAY);
}

#[test]
#[fork("MAINNET")]
fn test_raise_ethereum_outbound_limit_payloads() {
    let timelock = deploy_timelock();
    migrate_adapter(ADAPTER, OWNER, timelock.contract_address);
    migrate_token(TOKEN, OWNER, timelock.contract_address);

    // npm run op -- ops/examples/raise-ethereum-outbound-limit.json --dry-run
    let id = 0x5cf4552279cbda7c1d19ef46c3f01ff2409b03cf7f6c53066e3825bf1ee66ce;
    let schedule = array![
        0x7a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9,
        0x235ad988a03c0f8778fd9b49bba8bd7b167b275899201b631dc1f2eb8a64905, 0x5, 0x1, 0x7595,
        0x8ac7230489e80000, 0x15180, 0x0, 0x0, 0x0, 0x3f480,
    ];
    let execute = array![
        0x7a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9,
        0x235ad988a03c0f8778fd9b49bba8bd7b167b275899201b631dc1f2eb8a64905, 0x5, 0x1, 0x7595,
        0x8ac7230489e80000, 0x15180, 0x0, 0x0, 0x0,
    ];

    submit(timelock.contract_address, selector!("schedule"), schedule);
    assert!(timelock.is_operation_pending(id));

    start_cheat_block_timestamp_global(get_block_timestamp() + SOLV_MIN_DELAY);
    submit(timelock.contract_address, selector!("execute"), execute);
    assert!(timelock.is_operation_done(id));

    let limit = IRateLimiterDispatcher { contract_address: ADAPTER }
        .get_outbound_rate_limit(ETHEREUM_EID);
    assert_eq!(limit.limit, 10_000_000_000_000_000_000);
    assert_eq!(limit.window, 86400);
}

#[test]
#[fork("MAINNET")]
fn test_enable_inbound_rate_limit_batch_payloads() {
    let timelock = deploy_timelock();
    migrate_adapter(ADAPTER, OWNER, timelock.contract_address);
    migrate_token(TOKEN, OWNER, timelock.contract_address);

    // npm run op -- ops/examples/enable-inbound-rate-limit.json --dry-run
    let id = 0x6db56045a899f629407ca0559b0a3da0f603505a16953dfeb471cc80b3fa0bb;
    let schedule = array![
        0x2, 0x7a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9,
        0x235ad988a03c0f8778fd9b49bba8bd7b167b275899201b631dc1f2eb8a64905, 0x5, 0x1, 0x7595,
        0x4563918244f40000, 0x15180, 0x1,
        0x7a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9,
        0x147971cd2c7c1f716c08905419e79e9518483be05e9089821fa9d0a15654812, 0x2, 0x1, 0x1, 0x0, 0x1,
        0x3f480,
    ];
    let execute = array![
        0x2, 0x7a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9,
        0x235ad988a03c0f8778fd9b49bba8bd7b167b275899201b631dc1f2eb8a64905, 0x5, 0x1, 0x7595,
        0x4563918244f40000, 0x15180, 0x1,
        0x7a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9,
        0x147971cd2c7c1f716c08905419e79e9518483be05e9089821fa9d0a15654812, 0x2, 0x1, 0x1, 0x0, 0x1,
    ];

    submit(timelock.contract_address, selector!("schedule_batch"), schedule);
    assert!(timelock.is_operation_pending(id));

    start_cheat_block_timestamp_global(get_block_timestamp() + SOLV_MIN_DELAY);
    submit(timelock.contract_address, selector!("execute_batch"), execute);
    assert!(timelock.is_operation_done(id));

    let rate_limiter = IRateLimiterDispatcher { contract_address: ADAPTER };
    assert_eq!(rate_limiter.get_inbound_rate_limit(ETHEREUM_EID).limit, 5_000_000_000_000_000_000);
    assert!(rate_limiter.get_rate_limit_enabled().is_inbound_enabled);
    assert!(rate_limiter.get_rate_limit_enabled().is_outbound_enabled);
}
