/// Timelock that owns SolvBTC's LayerZero OFT adapter on Starknet.
///
/// A thin wrapper around OpenZeppelin's `TimelockControllerComponent` (Cairo v4.0.1) with no
/// custom logic. It mirrors the OpenZeppelin `TimelockController` Solv runs on Ethereum:
///
/// - Proposers schedule calls and can cancel them (`PROPOSER_ROLE` + `CANCELLER_ROLE`).
/// - Executors run a call once `min_delay` has passed (`EXECUTOR_ROLE`). Granting it to the zero
///   address makes execution open to anyone.
/// - The contract administers itself, so changing the delay or roles also goes through the delay.
///   Pass `admin = 0` to keep it that way.
#[starknet::contract]
pub mod SolvTimelockController {
    use openzeppelin_access::accesscontrol::AccessControlComponent;
    use openzeppelin_governance::timelock::TimelockControllerComponent;
    use openzeppelin_introspection::src5::SRC5Component;
    use starknet::ContractAddress;

    component!(path: AccessControlComponent, storage: access_control, event: AccessControlEvent);
    component!(path: SRC5Component, storage: src5, event: SRC5Event);
    component!(path: TimelockControllerComponent, storage: timelock, event: TimelockEvent);

    // Exposes the timelock, AccessControl and SRC5 entrypoints.
    #[abi(embed_v0)]
    impl TimelockMixinImpl =
        TimelockControllerComponent::TimelockMixinImpl<ContractState>;
    impl TimelockInternalImpl = TimelockControllerComponent::InternalImpl<ContractState>;

    #[storage]
    struct Storage {
        #[substorage(v0)]
        access_control: AccessControlComponent::Storage,
        #[substorage(v0)]
        src5: SRC5Component::Storage,
        #[substorage(v0)]
        timelock: TimelockControllerComponent::Storage,
    }

    #[event]
    #[derive(Drop, starknet::Event)]
    enum Event {
        #[flat]
        AccessControlEvent: AccessControlComponent::Event,
        #[flat]
        SRC5Event: SRC5Component::Event,
        #[flat]
        TimelockEvent: TimelockControllerComponent::Event,
    }

    /// # Arguments
    ///
    /// * `min_delay` - Minimum delay in seconds between scheduling and executing an operation.
    /// * `proposers` - Accounts granted `PROPOSER_ROLE` and `CANCELLER_ROLE`.
    /// * `executors` - Accounts granted `EXECUTOR_ROLE`.
    /// * `admin` - Optional extra `DEFAULT_ADMIN_ROLE` holder; zero disables it.
    #[constructor]
    fn constructor(
        ref self: ContractState,
        min_delay: u64,
        proposers: Span<ContractAddress>,
        executors: Span<ContractAddress>,
        admin: ContractAddress,
    ) {
        self.timelock.initializer(min_delay, proposers, executors, admin);
    }
}
