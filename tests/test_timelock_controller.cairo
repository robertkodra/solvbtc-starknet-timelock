//! Checks the constructor wiring of `SolvTimelockController`. The scheduling logic itself is
//! OpenZeppelin's and is exercised against the LayerZero adapter in `test_mainnet_fork`.

use openzeppelin_access::accesscontrol::DEFAULT_ADMIN_ROLE;
use openzeppelin_governance::timelock::{CANCELLER_ROLE, EXECUTOR_ROLE, PROPOSER_ROLE};
use openzeppelin_interfaces::accesscontrol::IACCESSCONTROL_ID;
use openzeppelin_interfaces::introspection::ISRC5_ID;
use openzeppelin_interfaces::timelock::{
    TimelockABIDispatcher, TimelockABIDispatcherTrait, TimelockABISafeDispatcher,
    TimelockABISafeDispatcherTrait,
};
use snforge_std::{
    CheatSpan, ContractClassTrait, DeclareResultTrait, cheat_caller_address, declare,
    start_cheat_block_timestamp_global, start_cheat_caller_address,
};
use solv_timelock::constants::SOLV_MIN_DELAY;
use starknet::ContractAddress;
use starknet::account::Call;

const PROPOSER: ContractAddress = 'PROPOSER'.try_into().unwrap();
const EXECUTOR: ContractAddress = 'EXECUTOR'.try_into().unwrap();
const OTHER: ContractAddress = 'OTHER'.try_into().unwrap();

fn deploy(admin: ContractAddress) -> TimelockABIDispatcher {
    let contract = declare("SolvTimelockController").unwrap().contract_class();
    let mut calldata = array![];
    SOLV_MIN_DELAY.serialize(ref calldata);
    array![PROPOSER].span().serialize(ref calldata);
    array![EXECUTOR].span().serialize(ref calldata);
    admin.serialize(ref calldata);
    let (address, _) = contract.deploy(@calldata).unwrap();
    TimelockABIDispatcher { contract_address: address }
}

#[test]
fn test_min_delay_is_72_hours() {
    assert_eq!(SOLV_MIN_DELAY, 259200);
    assert_eq!(deploy(0.try_into().unwrap()).get_min_delay(), 259200);
}

#[test]
fn test_constructor_grants_roles() {
    let timelock = deploy(0.try_into().unwrap());

    assert!(timelock.has_role(PROPOSER_ROLE, PROPOSER));
    assert!(timelock.has_role(CANCELLER_ROLE, PROPOSER));
    assert!(timelock.has_role(EXECUTOR_ROLE, EXECUTOR));

    assert!(!timelock.has_role(EXECUTOR_ROLE, PROPOSER));
    assert!(!timelock.has_role(PROPOSER_ROLE, EXECUTOR));
    assert!(!timelock.has_role(CANCELLER_ROLE, EXECUTOR));
}

#[test]
fn test_zero_admin_leaves_timelock_self_administered() {
    let timelock = deploy(0.try_into().unwrap());

    assert!(timelock.has_role(DEFAULT_ADMIN_ROLE, timelock.contract_address));
    assert!(!timelock.has_role(DEFAULT_ADMIN_ROLE, PROPOSER));
    assert!(!timelock.has_role(DEFAULT_ADMIN_ROLE, EXECUTOR));
    assert!(!timelock.has_role(DEFAULT_ADMIN_ROLE, 0.try_into().unwrap()));
}

#[test]
fn test_supports_interfaces() {
    let timelock = deploy(0.try_into().unwrap());
    assert!(timelock.supports_interface(ISRC5_ID));
    assert!(timelock.supports_interface(IACCESSCONTROL_ID));
}

#[test]
#[feature("safe_dispatcher")]
fn test_proposer_cannot_change_roles_or_delay_directly() {
    let timelock = deploy(0.try_into().unwrap());
    let safe = TimelockABISafeDispatcher { contract_address: timelock.contract_address };
    start_cheat_caller_address(timelock.contract_address, PROPOSER);

    assert!(safe.grant_role(PROPOSER_ROLE, OTHER).is_err());
    assert!(safe.update_delay(0).is_err());
}

#[test]
fn test_delay_change_goes_through_the_timelock() {
    let timelock = deploy(0.try_into().unwrap());
    let call = Call {
        to: timelock.contract_address,
        selector: selector!("update_delay"),
        calldata: array![86400].span(),
    };

    start_cheat_block_timestamp_global(1000);
    cheat_caller_address(timelock.contract_address, PROPOSER, CheatSpan::TargetCalls(1));
    timelock.schedule(call, 0, 0, SOLV_MIN_DELAY);

    // Only the outer call is cheated, so the timelock's call to itself keeps its real caller.
    start_cheat_block_timestamp_global(1000 + SOLV_MIN_DELAY);
    cheat_caller_address(timelock.contract_address, EXECUTOR, CheatSpan::TargetCalls(1));
    timelock.execute(call, 0, 0);

    assert_eq!(timelock.get_min_delay(), 86400);
}
