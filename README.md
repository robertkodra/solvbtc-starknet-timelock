# SolvBTC Starknet OFT timelock

This puts every admin seat of Solv's SolvBTC LayerZero OFT on Starknet behind a 72h OpenZeppelin `TimelockController`. LayerZero's contracts are unchanged: the timelock takes over the seats they already have.

**Status:** not deployed and not audited. `SOLV_MULTISIG` must be set to Solv's multisig, a Fordefi vault, before deploying.

**Mainnet rehearsal** against a mock of the adapter and token, with Fordefi: step by step in [REHEARSAL.md](REHEARSAL.md).

**Mainnet handover:** step by step in [MAINNET.md](MAINNET.md).

## Seats

| Seat | Before | After |
|---|---|---|
| Adapter `owner`: rate limits, peers, fees, enforced options, msg inspector, upgrades | Owner account | Timelock |
| Adapter `DEFAULT_ADMIN_ROLE` | Owner account | Timelock |
| Adapter `PAUSE_MANAGER_ROLE` (pause and unpause) | — | Multisig, instant |
| LayerZero endpoint delegate: libraries, DVNs, skip/clear/nilify/burn | Owner account | Timelock |
| Token governance admin: upgrade governors | Owner account | Timelock |
| Timelock proposer, canceller and executor | — | Multisig |
| Timelock admin | — | The timelock itself |

Mainnet addresses are in [scripts/src/config.ts](scripts/src/config.ts).

## Contract

`SolvTimelockController` ([src/timelock_controller.cairo](src/timelock_controller.cairo)) is OpenZeppelin Cairo 4.0.1's `TimelockControllerComponent` with AccessControl and SRC5. It adds no custom logic and isn't upgradeable.

- **Constructor:** `(min_delay, proposers, executors, admin)`.
- **Deployed with:** `min_delay = 259200` (72h); the multisig as proposer and executor; `admin = 0`, so the timelock administers itself.
- **Address:** deployed through the UDC with salt `SOLV_TIMELOCK` and no deployer in the address. So the address follows from the class hash and the constructor arguments, and `migration` and `verify` recompute it instead of trusting it.
- **Class hash:** `0x072cadf4388cde1302e61cee493ec0a46986d5847d995fbfbc5261ba405a6939`

## Layout

| Path | Contents |
|---|---|
| `src` | The contract |
| `tests` | Unit tests, plus mainnet-fork tests against Solv's deployed adapter, token and endpoint, and against the rehearsal's mock |
| `scripts/src` | TypeScript tooling (see Scripts) |
| `scripts/sign` | The signing page served by `npm run sign` |
| `scripts/ops` | `readiness.json` for the handover, and example operation specs |
| `scripts/check-layerzero-class.sh` | Checks that the deployed adapter is unmodified LayerZero code |

## Scripts

Run these from `scripts/` with Node 22 or later, after `npm ci`.

- **Environment:**
  - `NETWORK`, one of three modes:
    - `mainnet` (the default): Solv's real adapter, token and owner, fixed in `config.ts`; 72h only. Stops if any `MIRROR_*` variable is set;
    - `mainnet-rehearsal`: Starknet mainnet, against a mock adapter and token. Every script prints `MAINNET REHEARSAL: …` first, and stops if a `MIRROR_*` address is one of Solv's real contracts or its owner, or if `SOLV_TIMELOCK` is the 72h timelock for `SOLV_MULTISIG`;
    - `sepolia`: the same mock on Sepolia, for development;
  - `STARKNET_RPC_URL`: optional, defaulting to `https://{mainnet,sepolia}.nodes.starknet.org/rpc/v0_10`. Every script stops if the RPC serves a different chain than `NETWORK`;
  - `SOLV_MULTISIG` and `SOLV_TIMELOCK`;
  - Rehearsals only: `MIRROR_ADAPTER`, `MIRROR_TOKEN` and `MIRROR_OWNER`, printed by `npm run mirror`, select the mock. There is no default: every script except `mirror` stops if one is missing.
- **Keys are read from the environment only**, and only by `deploy` and the Sepolia `--send` options. Outputs go to `scripts/out/`, which is gitignored. Every file for the page names the `NETWORK` it was built for.

| Command | What it does |
|---|---|
| `npm run deploy` | Declares the timelock if needed and deploys it with the multisig's roles, after checking the class hash and that the multisig is a deployed contract.<br>• Simulates unless you pass `--send`.<br>• Needs `DEPLOYER_ADDRESS` and `DEPLOYER_PRIVATE_KEY`.<br>• `--min-delay` works in rehearsals only, and must not be 72h there: with the same multisig, that would be the real timelock's address. |
| `npm run verify -- --expect before\|after` | Read-only check of the adapter, endpoint, token and timelock seats, including that neither the owner nor the multisig holds the adapter manager roles or the token upgrade governor role.<br>• With `SOLV_TIMELOCK` set it also checks the timelock's class, delay (72h, real mainnet only), address and roles, and that execution isn't open to anyone.<br>• With `SOLV_MULTISIG` set: 15 checks without a timelock; with one, 27 on mainnet and 26 in a rehearsal (no delay row).<br>• `after` requires `SOLV_TIMELOCK` and `SOLV_MULTISIG`. |
| `npm run migration` | Pre-flight checks, then builds the 7-call handover into `migration.json` (for a wallet) and `migration.toml` (for `sncast multicall run`). It refuses to continue unless:<br>• the timelock has the reviewed class and, on real mainnet, a 72h delay (a rehearsal accepts any delay);<br>• its address is the one deployed for this multisig and delay;<br>• the multisig still holds its roles and is a deployed contract;<br>• the readiness op is pending.<br>`--simulate` runs the handover as the current owner against live state. `--dry-run` skips the checks and accepts placeholders. `--send` (Sepolia only) signs with `OWNER_PRIVATE_KEY`. |
| `npm run op -- <spec.json>` | Builds the `schedule`, `execute` and `cancel` calls for an operation spec, using the delay read from the chain, and checks the operation id against the timelock's `hash_operation_batch`.<br>• `--dry-run` builds the calls before a timelock exists, with a placeholder address and a 72h delay, into `op-<name>.dry-run.json` (not for signing). A spec that targets `timelock` still needs `SOLV_TIMELOCK`. |
| `npm run pause-calls` | Writes the multisig's `pause` and `unpause` calls on the adapter to `pause.json` and `unpause.json`, and prints whether the adapter is paused and the multisig holds `PAUSE_MANAGER_ROLE`. |
| `npm run sign` | Serves a signing page on `localhost:5174` (another port with `SIGN_PORT`). It shows the calls in a `scripts/out/` file (`mirror.json`, `migration.json`, an op's `schedule`, `execute` and `cancel`, or `pause.json`/`unpause.json`) and asks a browser wallet to sign them.<br>• Shows the mode: a red banner on mainnet, amber with `MAINNET REHEARSAL: …` in a rehearsal.<br>• Refuses to send if the wallet is on another chain, for a file built for another `NETWORK`, for a `.dry-run` file, and, in a mainnet rehearsal, for any call to Solv's real contracts.<br>• Warns if the account isn't the file's signer (owner, multisig, or an address). A `{"calls": [...]}` file may name it in `signer`; without one, the page says the signer wasn't checked.<br>• Re-reads the wallet's selected account before signing, and stops if it changed.<br>• **Disconnect** only forgets the account (the wallet API has none): select another account in the wallet, then connect again.<br>• Never handles a key. |
| `npm run typecheck` | Runs `tsc`. |
| `npm run mirror` | Rehearsals only: the mock. Solv's adapter and token classes, LayerZero's endpoint on that chain (the real one on mainnet), mainnet's rate limits, no peers, and every seat held by `MIRROR_OWNER`, as on mainnet.<br>• One transaction from `MIRROR_DEPLOYER` (default `MIRROR_OWNER`): both deploys through the Universal Deployer, the limits, and, if the deployer isn't the owner, the hand-off of every seat. Written to `mirror.json` for the page after a simulation against the live chain.<br>• Needs a new `MIRROR_RUN` per rehearsal. On mainnet, also checks the limits against Solv's adapter.<br>• `--dry-run` uses placeholder accounts, for `tests/test_mirror_rehearsal.cairo`. `--send` (Sepolia only) signs with `DEPLOYER_PRIVATE_KEY`.<br>• Prints the `MIRROR_*` line to export. |
| `./check-layerzero-class.sh` | Builds LayerZero's `oft_mint_burn` at `e9c982b` with Scarb 2.14.0, and compares it with the class of Solv's adapter, read from mainnet. |

**Operation spec:** `calls[]` of `{ to, entrypoint, args }`, where `to` is `adapter`, `token`, `endpoint`, `timelock` or an address. Use `args` with named arguments (enums as `{ "$enum": "Variant" }`) or raw `calldata`. `salt`, `predecessor` and `delay` are optional. See [scripts/ops/examples](scripts/ops/examples).

## Handover

Run these from `scripts/` with `SOLV_MULTISIG` set, and `SOLV_TIMELOCK` once the timelock is deployed.

1. Build and install:
   ```bash
   scarb build
   ```
   ```bash
   npm ci
   ```
2. Deploy the timelock. Run it without `--send` first to simulate:
   ```bash
   npm run deploy -- --send
   ```
3. **Prove the multisig works:** it schedules [ops/readiness.json](scripts/ops/readiness.json), a harmless call. Build the call with:
   ```bash
   npm run op -- ops/readiness.json
   ```
4. Run the pre-flight checks and dry-run the handover against live state:
   ```bash
   npm run migration -- --simulate
   ```
5. The current owner signs the one multicall: `migration.json` in their wallet through `npm run sign`, or `migration.toml` with sncast. It's all-or-nothing:
   - adapter: `grant_role(DEFAULT_ADMIN, timelock)`, `grant_role(PAUSE_MANAGER, multisig)`, `set_delegate(timelock)`, `transfer_ownership(timelock)`, `renounce_role(DEFAULT_ADMIN, owner)`;
   - token: `register_governance_admin(timelock)`, `remove_governance_admin(owner)`.
6. Check the result:
   ```bash
   npm run verify -- --expect after
   ```
7. The multisig cancels the readiness op.

**After the handover:**
- **Making a change:** `npm run op`, then the multisig submits `schedule`, for example through `npm run sign`. At least 72h later it submits `execute`, or `cancel` to drop the change.
- **Emergency:** the multisig pauses the adapter directly, without the timelock: `npm run pause-calls`, then it signs `pause.json`, for example through `npm run sign`. `unpause.json` undoes it.

## Build and test

The toolchain is pinned in [.tool-versions](.tool-versions): Scarb 2.21.0 and Starknet Foundry 0.64.1. The fork tests read mainnet through `https://mainnet.nodes.starknet.org/rpc/v0_10`, which must serve block 17075000. `scarb test` runs them on one thread to stay under that RPC's rate limit.

```bash
scarb test
```

| Module | Covers |
|---|---|
| `test_timelock_controller` (6) | The 72h delay, roles and self-admin. The delay and roles change only through the timelock. |
| `test_mainnet_fork` (15) | Against the live contracts, forked at block 17075000:<br>• the handover moves every seat;<br>• the old owner is refused everywhere;<br>• the 72h boundary holds;<br>• cancel works, and outsiders are refused;<br>• endpoint config, token governance and upgrades go only through the timelock;<br>• pause works, and minting works after unpause;<br>• ownership can be handed back. |
| `test_mirror_rehearsal` (2) | Replays felts from `NETWORK=mainnet-rehearsal npm run mirror -- --dry-run` on the fork, then the whole rehearsal on the mock with a 600s timelock and an arbitrary account as multisig: readiness op, handover, old owner refused, pause, a change refused early and executed after 600s, cancel. Solv's real contracts are checked untouched. |
| `test_script_payloads` (3) | Replays felts from `npm run migration -- --dry-run` and `npm run op -- --dry-run`, copied into the test, on the fork. Regenerate them after changing a script. |

LayerZero's packages pin OpenZeppelin 2.0.0, which can't share a build with 4.0.1. So the tests call the deployed classes through the interfaces in [layerzero.cairo](tests/layerzero.cairo).

## Constraints

- **Adapter ownership transfer is one-step.** So `migration` won't produce anything to sign until its pre-flight checks pass.
- **Only the timelock may hold** the adapter's rate-limiter, fee and upgrade manager roles, and the token's upgrade governor role. The token's upgrade delay is 0, so any other holder would bypass the 72h.
- **The token rejects `renounce(GOVERNANCE_ADMIN)`,** so the handover uses `remove_governance_admin(owner)`.
- **Pause is the only instant action,** and the same role unpauses.
- **LayerZero tooling that sends transactions directly** (wiring, DVN config) must instead schedule them through the timelock, using `calldata` in an operation spec.
