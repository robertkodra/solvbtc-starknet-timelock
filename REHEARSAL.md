# Solv Sepolia rehearsal runbook: timelock handover

**Private.** It describes how SolvBTC's Starknet admin seats move, before that is public.

This is a dry run of the mainnet handover on Starknet Sepolia, against a test copy ("mirror") of SolvBTC's adapter and token, with a 600s delay instead of 72h. You deploy the test copy and the timelock, move every seat to the timelock, then use it: schedule, execute, cancel, pause. Wallet: **Ready** (formerly Argent X), the tested wallet, for both the multisig and the owner account.

Repo `robertkodra/solvbtc-starknet-timelock`, branch `rehearsal`, commit `7a12141` or later. Commands run from `scripts/` unless stated.

## Before the call

Have ready on Starknet Sepolia:

| Item | Requirement |
|---|---|
| Sepolia multisig | Ready multisig, same threshold as planned for mainnet, deployed on-chain, enough signers on the call |
| Sepolia owner account | Ready account, deployed on-chain, not the multisig. Plays today's mainnet owner |
| Deployer account | Any deployed Sepolia account whose private key you can put in an env var. Deploys the test copy and the timelock. Gets no rights on the timelock; the key stays on your machine |
| Sepolia STRK | On the owner, the multisig (about 7 transactions) and the deployer |

Toolchain:

| Tool | Version |
|---|---|
| Scarb | 2.21.0 (another version gives another class hash, and `deploy` refuses it) |
| Starknet Foundry (`sncast`) | 0.64.1 |
| Node | 22 or later |
| Browser | Ready extension holding the owner account and the multisig |

**Who does what.** You run every step below; we are on the call.

## Steps

Use two terminals in `scripts/`: **T1** for every script, **T2** only for the signing page (`npm run sign`). Each terminal has its own variables, so T2 needs the same exports as T1. Every command block starts with a comment saying where it runs. After a new file appears in `scripts/out/`, reload the page.

To sign on the page: connect the wallet, click the file, pick the action, check that box 4 says `Network and signer match.`, click **Sign with wallet**, confirm, approve in the wallet. For the multisig, signers confirm up to the threshold, then one clicks the wallet's own **Execute** to send it. That button sends whatever action you signed (`schedule`, `execute` or `cancel`). It is not the timelock's `execute` action.

**1. Install and build.** Gets the code, installs the toolchain, and builds the timelock contract locally, so the deploy can prove it is the reviewed build. Run from the folder you want the repo in.
```bash
# T1: get the code
git clone https://github.com/robertkodra/solvbtc-starknet-timelock.git && cd solvbtc-starknet-timelock && git checkout rehearsal

# T1: install asdf, the version manager used below (skip if `asdf --version` works).
# macOS with Homebrew; other systems: https://asdf-vm.com/guide/getting-started.html
brew install asdf
echo 'export PATH="${ASDF_DATA_DIR:-$HOME/.asdf}/shims:$PATH"' >> ~/.zshrc && source ~/.zshrc

# T1: install Scarb and Starknet Foundry at the versions pinned in .tool-versions (skip if you have them)
asdf plugin add scarb
asdf plugin add starknet-foundry
asdf install

# T1: install Node 22 or later (skip if `node --version` shows v22 or later).
# With nvm (install it from https://github.com/nvm-sh/nvm), or download Node from https://nodejs.org
nvm install 22

# T1: check the versions, then build
scarb --version && sncast --version && node --version
scarb build && cd scripts && npm ci
```
Pass: `scarb 2.21.0`, `sncast 0.64.1`, Node `v22` or later, and the last line exits 0.

**2. Deploy the test copy and set the environment.** Creates a Sepolia stand-in for SolvBTC's adapter and token (same classes, mainnet's rate limits) with every admin seat held by your owner account, as on mainnet today, then points the scripts at it. Rehearsal only: on mainnet the real contracts exist, so the deploy is skipped.

T1 (the key isn't echoed). `MIRROR_RUN` is any number this deployer hasn't used yet; the plan says `(already deployed)` if it has.
```bash
# T1 only
export NETWORK=sepolia MIRROR_RUN=1 MIRROR_OWNER=<SOLV_SEPOLIA_OWNER>
export DEPLOYER_ADDRESS=<SOLV_DEPLOYER_ADDRESS>
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY
npm run sepolia-mirror
npm run sepolia-mirror -- --send
```
Pass: the plan's `seats` line ends `then handed to <SOLV_SEPOLIA_OWNER>`. The send prints `Deploy tx`, `Limits tx`, `Seats tx`, then a line starting `export NETWORK=sepolia MIRROR_ADAPTER=`. (No `Seats tx` if the owner is also the deployer.)

Then, in both terminals:
```bash
# T1 and T2: first paste the export line printed above, then
export SOLV_MULTISIG=<SOLV_SEPOLIA_MULTISIG>
export SEPOLIA_RPC=https://sepolia.nodes.starknet.org/rpc/v0_10   # for sncast
```

**3. Check the seats before.** Reads the chain and shows who holds each admin seat. Nothing is sent.
```bash
# T1
npm run verify -- --expect before
```
Pass: `15/15 checks passed`; `adapter owner` and `endpoint delegate` show your owner account.

Reading the output:
- `adapter owner` and `DEFAULT_ADMIN: current owner`: the owner account runs the bridge and can grant roles.
- `PAUSE_MANAGER`, `RATE_LIMITER_MANAGER`, `FEE_MANAGER`, `UPGRADE_MANAGER` for the owner and the multisig: shortcut roles. Nobody holds them, so there is no way around the owner.
- `endpoint delegate`: the seat on LayerZero's endpoint that sets this bridge's DVNs and libraries and can skip or clear messages.
- `token governance admin`, `token upgrade governor`, `token upgrade delay`: who can appoint a token upgrader, that nobody is one, and that the token's own delay is 0.

**4. Simulate the timelock deploy.** A dry run: checks the build and the multisig, and prints the address the timelock will get. Nothing is sent. Use T1, where the deployer variables from step 2 are still set.
```bash
# T1
npm run deploy -- --min-delay 600
```
Pass: `(matches reviewed build)`, `600s (10m)`, a `Simulated … deploy  ok` line, then `Simulation only`. Note the `Timelock address`.

**5. Deploy the timelock.** Deploys it with the multisig as proposer, canceller and executor, and the timelock as its own admin. The deployer gets no rights.
```bash
# T1
npm run deploy -- --send --min-delay 600
unset DEPLOYER_PRIVATE_KEY DEPLOYER_ADDRESS
```
Pass: all six `Checks` are `true`, then `Timelock at <TIMELOCK>`, the same address as step 4.

**6. Confirm the timelock.** Checks it is the reviewed contract, at the address that follows from your multisig and delay, with the right roles. No seat has moved yet. Export in T1 and T2.
```bash
# T1 and T2
export SOLV_TIMELOCK=<TIMELOCK>
# T1
npm run verify -- --expect before
```
Pass: `PASS  timelock address = deployed for multisig` and `26/26 checks passed`.

**7. Multisig schedules the readiness op.** A harmless call that proves the signers, the wallet and the page work before anything irreversible. The handover script refuses to continue until it is pending.
```bash
# T1
npm run op -- ops/readiness.json
# T2: needs every export above (steps 2 and 6). Leave it running for the rest of the rehearsal
npm run sign
```
Open `http://localhost:5174`. The banner must say `Network: sepolia` and list your multisig and timelock; if it says mainnet, T2 is missing the exports. Connect the **multisig**, sign `op-readiness.json` with action `schedule`. Re-run the `op` command in T1.
Pass: `status scheduled, executable from <time>`.

**8. Pre-flight and simulate the handover.** Runs the safety checks, builds the 7 calls into `migration.json`, and simulates them as the current owner against live state. Nothing is sent.
```bash
# T1
npm run migration -- --simulate
```
Pass: `Timelock … checked`, 7 calls listed, `Simulation against sepolia: succeeded.`

**9. Owner signs the handover.** The one transaction that moves every seat from the owner to the timelock and gives the multisig the pause role. All 7 calls succeed or none do. Reload the page, connect the **owner**, sign `migration.json` (7 calls). Record the tx.
Pass: the page shows `Submitted to the wallet.` and its Voyager link shows the transaction succeeded.

**10. Check the seats after.** The same check as step 3, now expecting the timelock in every seat and the old owner in none.
```bash
# T1
npm run verify -- --expect after
```
Pass: `26/26 checks passed (expecting state after migration)`.

**11. Old owner is refused.** Simulates the handover again as the old owner. It must fail: that account has no powers left.
```bash
# T1
npm run migration -- --simulate
```
Pass: `Simulation REVERTED:` with `Caller is missing role`, exit code 1.

**12. Schedule a rate-limit change.** The normal way to change the bridge from now on: the multisig schedules it, and it can run only after the delay. Do this before 13 and 14: they fit in the 10-minute wait.
```bash
# T1
npm run op -- ops/examples/raise-ethereum-outbound-limit.json
```
Page: multisig, `op-raise-ethereum-outbound-limit.json`, action `schedule`. Re-run `op`.
Pass: `status scheduled, executable from <T>`. Note `<T>`.

**13. Try to execute early.** Proves the delay is enforced. Immediately, same file, action `execute`, from the multisig.
Pass: Ready refuses before sending, with `argent/multicall-failed` wrapping `Timelock: expected Ready op`. If it is sent anyway, it must land before `<T>` and revert with that reason.

**14. Pause and unpause during the wait.** The one instant power: the multisig stops and restarts bridging without the timelock.
```bash
# T1
npm run pause-calls
sncast call --url $SEPOLIA_RPC --contract-address $MIRROR_ADAPTER --function is_paused
```
Sign `pause.json` from the multisig, then re-run the `sncast call`. Sign `unpause.json`, re-run it again.
Pass: `Response: true` after the pause, `Response: false` after the unpause.

**15. Execute after the delay.** The multisig runs the scheduled change. After `<T>`: page, same file, action `execute`, from the multisig.
```bash
# T1
npm run op -- ops/examples/raise-ethereum-outbound-limit.json
sncast call --url $SEPOLIA_RPC --contract-address $MIRROR_ADAPTER --function get_outbound_rate_limit --calldata 30101
```
Pass: `status done`; `limit: 10000000000000000000_u128` (was `5000000000000000000_u128`).
Optional: stay paused through step 15. Expected (not yet observed): the execute succeeds and `is_paused` stays `true`. Then unpause.

**16. Cancel the readiness op.** Removes the harmless call from step 7, and shows a scheduled change can be withdrawn. Page: multisig, `op-readiness.json`, action `cancel`. Re-run `npm run op -- ops/readiness.json`.
Pass: `status not scheduled`. Cancel it; don't execute it.

**17. Final check.** The end state: the timelock holds every seat, and the multisig holds only its timelock roles and pause.
```bash
# T1
npm run verify -- --expect after
```
Pass: `26/26 checks passed`. Stop the page with Ctrl+C in T2.

## Results (Solv fills in)

Addresses: adapter `____`, token `____`, owner `____`, multisig (threshold) `____`, timelock `____`.

| # | Step | Expected | Result | Tx |
|---|---|---|---|---|
| 3 | verify before | 15/15 | | — |
| 5 | Deploy timelock | All checks `true` | | |
| 6 | verify before, with timelock | 26/26 | | — |
| 7 | Schedule readiness op | Scheduled | | |
| 8 | Simulate handover | Succeeded | | — |
| 9 | Owner signs handover | Succeeded | | |
| 10 | verify after | 26/26 | | — |
| 11 | Old owner re-simulates | Reverted, `Caller is missing role` | | — |
| 12 | Schedule rate-limit change | Scheduled, executable from T | | |
| 13 | Execute before T | Refused, `expected Ready op` | | |
| 14 | Pause, unpause | `true`, then `false` | | |
| 15 | Execute after T | Limit 5 → 10, op `done` | | |
| 16 | Cancel readiness op | `not scheduled` | | |
| 17 | verify after | 26/26 | | — |

Wallet notes:

## Troubleshooting

| Message | Fix |
|---|---|
| `npm error enoent Could not read package.json` / `ENOENT … contract_class.json` | Run scripts from `scripts/`; run `scarb build` at the repo root |
| `NETWORK=sepolia needs the mirror's addresses; missing …` | Paste the `export` line `sepolia-mirror` printed in this terminal (step 2) |
| `MIRROR_OWNER … is not a deployed account on Sepolia.` | Deploy the owner account from Ready first (usually its first transaction) |
| `No contract deployed at SOLV_MULTISIG …` | Deploy the multisig from Ready (usually its first transaction), or fix the address |
| `readiness op … is not pending: the multisig must schedule ops/readiness.json first` | Do step 7 and collect all confirmations. If `op` says `status done`, tell us |
| No `Connect Ready` button, or `No Starknet wallet found in this browser.` | Unlock Ready, reload |
| `The connected account isn't the multisig (…)` / `… isn't the owner (…)` / `The wallet's selected account changed to …` | **Disconnect**, select the right account in Ready, **Connect**, sign again |
| `Wallet error: An error occurred (UNKNOWN_ERROR)` | The account selected in Ready differs from the page's. Disconnect, select, connect, sign again |
| `Timelock: expected Ready op` | Executed before `<T>` (expected only in step 13). Wait, re-run `op` |
| `npm run sign` fails with `EADDRINUSE` | `export SIGN_PORT=5175`, restart, open that port |

## Mainnet differences

| | Sepolia | Mainnet |
|---|---|---|
| Delay | 600s via `--min-delay` | 72h; `--min-delay` is refused |
| Delay check | `migration` and `verify` accept any delay | Both require exactly 259200s |
| `verify` with a timelock | 26 checks | 27 checks (one more for the delay) |
| Signing page, box 4 | `Network and signer match.` | Always `Mainnet: this transaction is real.`; `Network and signer match.` never appears |
| Test copy | Deployed in step 2 | Not needed: the real adapter and token exist |
| Adapter, token, owner | From `MIRROR_*` | Fixed in `config.ts`; `MIRROR_*` ignored |
| Timelock class | Already declared | `deploy` declares it first |
| Handover | Page | Page (`migration.json`) or `sncast multicall run` (`migration.toml`); `migration --send` is disabled |
| Execute | After ~10 minutes | After 72h or more |

## Changing the setup

### Rehearsal parameters

| Change | How |
|---|---|
| Delay | `npm run deploy -- --min-delay <seconds>` in steps 4 and 5 (Sepolia only). Keep it long enough for steps 13–14 |
| Multisig | Export the new `SOLV_MULTISIG` in T1 and T2 before step 3, restart the page. It must be deployed and not the owner |
| Timelock address | Follows from the class, the delay and the multisig only. A new delay or multisig gives a new address; the same pair gives the same one |
| Repeat a rehearsal | Run step 2 again with a new `MIRROR_RUN`, and export the new line. With the same multisig and delay, `deploy` prints `Already deployed with this configuration.` and reuses the timelock, which works only if its readiness op was cancelled, not executed. For a fresh timelock, change the delay (e.g. `--min-delay 601`) |
| RPC | `export STARKNET_RPC_URL=<url>`. Scripts stop if it serves another chain. `sncast` uses `$SEPOLIA_RPC` |
| Page port | `export SIGN_PORT=<port>` before `npm run sign`, open `http://localhost:<port>` |

### After the handover

Every change below goes through the timelock (72h on mainnet) unless stated: write a spec, `npm run op -- <file>`, the multisig signs `schedule` on the page, then `execute` after the delay. `op` needs `SOLV_TIMELOCK` set.

**Bridge settings.** Spec format: `{ "description", "calls": [{ "to", "entrypoint", "args" }] }`, where `to` is `adapter`, `token`, `endpoint`, `timelock` or an address. Use named `args` (enums as `{ "$enum": "Variant" }`) or raw `calldata`. `salt`, `predecessor` and `delay` are optional. Copy `scripts/ops/examples/`. Several calls run as one `schedule_batch`/`execute_batch`. LayerZero tooling that sends directly must instead go through a spec, using `calldata`.

**Cancel a scheduled change.** Run `npm run op -- <same file>` (same `salt`), sign action `cancel` from the multisig. `status not scheduled` confirms it. A cancelled op can be scheduled again.

**Change the delay.** The timelock calls its own `update_delay`. The change itself waits the current delay. Ops already scheduled keep their time; later ones need the new delay.
```json
{
  "description": "Change the timelock's minimum delay to 96h",
  "calls": [{ "to": "timelock", "entrypoint": "update_delay", "args": { "new_delay": 345600 } }]
}
```
Warning: `0` removes the protection; a very large value makes every later change, including undoing it, wait that long.

**Replace or add a multisig.** One batch: grant the new multisig proposer, canceller and executor on the timelock and the pause role on the adapter, then revoke the old one's. The old multisig schedules and executes it. To add rather than replace, drop the four `revoke_role` calls. Replace both placeholders with full addresses.
```json
{
  "description": "Replace the multisig: grant the new one its roles, then revoke the old one's",
  "calls": [
    { "to": "timelock", "entrypoint": "grant_role", "args": { "role": "0x9aa5aeb3702cfd50b6b62bc4532604938f21248a27a1d5ca736082b6819cc1", "account": "<NEW_MULTISIG>" } },
    { "to": "timelock", "entrypoint": "grant_role", "args": { "role": "0x1643c72710c63c0180259aba6b2d05451e3591a24e58b62239378085726f783", "account": "<NEW_MULTISIG>" } },
    { "to": "timelock", "entrypoint": "grant_role", "args": { "role": "0xaa0f3194971a2a116679f7c2090f6939c8d4e01a2a8d7e41d55e5351469e63", "account": "<NEW_MULTISIG>" } },
    { "to": "adapter", "entrypoint": "grant_role", "args": { "role": "0x50415553455f4d414e414745525f524f4c45", "account": "<NEW_MULTISIG>" } },
    { "to": "adapter", "entrypoint": "revoke_role", "args": { "role": "0x50415553455f4d414e414745525f524f4c45", "account": "<OLD_MULTISIG>" } },
    { "to": "timelock", "entrypoint": "revoke_role", "args": { "role": "0x9aa5aeb3702cfd50b6b62bc4532604938f21248a27a1d5ca736082b6819cc1", "account": "<OLD_MULTISIG>" } },
    { "to": "timelock", "entrypoint": "revoke_role", "args": { "role": "0x1643c72710c63c0180259aba6b2d05451e3591a24e58b62239378085726f783", "account": "<OLD_MULTISIG>" } },
    { "to": "timelock", "entrypoint": "revoke_role", "args": { "role": "0xaa0f3194971a2a116679f7c2090f6939c8d4e01a2a8d7e41d55e5351469e63", "account": "<OLD_MULTISIG>" } }
  ]
}
```
Roles, in order: `PROPOSER_ROLE`, `CANCELLER_ROLE`, `EXECUTOR_ROLE` (timelock), `PAUSE_MANAGER_ROLE` (adapter). Afterwards, export the new `SOLV_MULTISIG`. `verify` will then FAIL `timelock address = deployed for multisig`, as it will after a delay change (and, on mainnet, the delay row). That is expected: the address records the multisig and delay at deployment.
Warning: if the new address is wrong or not a working multisig, nobody can use the timelock again. Check it is deployed and its signers can sign before scheduling. Never revoke without granting in the same batch.

**Multisig signers or threshold.** Done in Ready, without the timelock: the multisig sends a transaction to itself (`add_signers`, `remove_signers`, `replace_signer`, `change_threshold`), confirmed by the current threshold. The timelock roles belong to the multisig's address, which doesn't change.
Warning: a threshold above the number of signers who can still sign freezes the multisig, and with it the timelock.

**Emergency pause.** Instant, no timelock: `npm run pause-calls`, the multisig signs `pause.json`; `unpause.json` undoes it. Pause stops bridging (sends and receives) only.
