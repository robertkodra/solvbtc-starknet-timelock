# Solv mainnet rehearsal runbook: timelock handover with Fordefi

**Private.** It describes how SolvBTC's Starknet admin seats move, before that is public.

This is a full run of the handover on **Starknet mainnet**, against a mock copy of SolvBTC's adapter and token, with a 600s delay instead of 72h and a Fordefi vault as the multisig. You deploy the mock and a rehearsal timelock, move every seat of the mock to the timelock, then use it: schedule, execute, cancel, pause. Every wallet signature goes through the signing page (`npm run sign`), as on the day.

**The transactions are real and cost STRK. They never touch Solv's real adapter, token or owner.** Every script runs with `NETWORK=mainnet-rehearsal`: it takes the mock's addresses from `MIRROR_*`, and stops if any of them is Solv's real adapter, token, endpoint or owner, or if `SOLV_TIMELOCK` is the real 72h timelock. The signing page refuses files built for another `NETWORK` and any call to Solv's real contracts.

The mock: Solv's adapter and token classes (already on mainnet), LayerZero's real mainnet endpoint, mainnet's rate limits (outbound to Ethereum 5 SolvBTC per 24h, inbound off), token name `Timelock Rehearsal Mock`, symbol `tlMOCK` (deliberately not Solv's name). It has no peers, so it can't bridge anything.

Repo `robertkodra/solvbtc-starknet-timelock`, tag or commit **`<REHEARSAL_TAG>`** (agreed before the call). Commands run from `scripts/` unless stated.

## Before the call

Have ready on Starknet mainnet:

| Item | Requirement |
|---|---|
| Fordefi vault (the multisig) | A Starknet vault, activated (deployed) on-chain and funded with STRK, with its approval policy set as planned for mainnet: approvers and threshold. Approvers available on the call. It can be the vault you will use on the day: the rehearsal timelock has its own address (it commits to the 600s delay) |
| Fordefi extension | In the browser that opens the signing page, logged in to a user who can initiate transactions from the vault |
| Mock owner account | Any deployed mainnet account you hold in a browser wallet, not the vault. Plays today's owner: deploys the mock, then signs the handover |
| Deployer account | Any deployed mainnet account whose private key you can put in an environment variable. Deploys the timelock; gets no rights on it. Not the vault or the mock owner |
| STRK | On the mock owner (2 transactions), the vault (about 7) and the deployer (the deploy). Each simulation prints its fee |

Toolchain:

| Tool | Version |
|---|---|
| Scarb | 2.22.0 (another version gives another class hash, and `deploy` refuses it) |
| Starknet Foundry (`sncast`) | 0.64.1 |
| Node | 22 or later |
| Browser | Fordefi extension (the vault) and the mock owner's wallet |

**Who does what.** You run every step below; we are on the call.

## Steps

Use two terminals in `scripts/`: **T1** for every script, **T2** only for the signing page (`npm run sign`). Each terminal has its own variables, so T2 needs the same exports as T1. Every command block starts with a comment saying where it runs. The page reads its variables when it starts: after a new export, stop it (Ctrl+C) and start it again. It lists `scripts/out/` once per page load: after a new file appears, reload the page.

What the page shows in a rehearsal:
- The banner says `Network: mainnet-rehearsal`, in amber, then the warning `MAINNET REHEARSAL: real Starknet mainnet transactions that cost STRK, against the mock adapter and token, not Solv's.`, then the addresses it knows. `adapter`, `token` and `owner` must be the mock's, never the addresses in [MAINNET.md](MAINNET.md) section 1.
- Box 4 always shows `Mainnet rehearsal: this transaction is real and costs STRK, but it targets the mock contracts, not Solv's.`. That warning alone is the pass: it means the network, the file and the signer match. Any other line in box 4 means stop.

To sign: connect the wallet, click the file, pick the action, check box 4, click **Sign with wallet**, confirm, approve in the wallet. From the vault, the Fordefi extension takes the transaction and the vault's approval policy decides who else approves before Fordefi sends it. Don't count on Fordefi to stop a transaction that would fail: in our own run it sent one, and the chain reverted it (step 13). How the request and the approvals look in Fordefi, and whether the page gets a transaction hash back: recorded in this rehearsal (results, "Fordefi notes").

To switch account: **Disconnect** on the page (it only forgets the account), select the other account in the wallet, **Connect** again.

**1. Install and build.** Gets the code, installs the toolchain, and builds the timelock contract locally, so the deploy can prove it is the reviewed build. Run from the folder you want the repo in.
```bash
# T1: get the code
git clone https://github.com/robertkodra/solvbtc-starknet-timelock.git && cd solvbtc-starknet-timelock && git checkout <REHEARSAL_TAG>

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
Pass: `scarb 2.22.0`, `sncast 0.64.1`, Node `v22` or later, the last line exits 0, and `scripts/out/` does not exist yet.

**2. Build the mock.** Computes the mock's addresses, checks the mock copies today's real limits, simulates its deployment against live mainnet, and writes it to `mirror.json`: one transaction from the mock owner that deploys the token and the adapter through the Universal Deployer and sets the limits. Nothing is sent yet. `MIRROR_RUN` is any number this owner hasn't used.
```bash
# T1
export NETWORK=mainnet-rehearsal MIRROR_RUN=1 MIRROR_OWNER=<MOCK_OWNER>
npm run mirror
```
Pass: `Mock for mainnet-rehearsal, run 1:` with `seats     owner <MOCK_OWNER>, who also deploys it`, `real      Solv's adapter today: … (the same)`, `Simulation against mainnet-rehearsal: succeeded (4 calls, …)`, `Wrote scripts/out/mirror.json`, then a line starting `In every terminal: export NETWORK=mainnet-rehearsal MIRROR_ADAPTER=`.

Then, in both terminals:
```bash
# T1 and T2: first paste the export line printed above (without "In every terminal: "), then
export SOLV_MULTISIG=<VAULT>
export MAINNET_RPC=https://mainnet.nodes.starknet.org/rpc/v0_10   # for sncast
```
```bash
# T2: leave it running for the rest of the rehearsal
npm run sign
```
Open `http://localhost:5174`. Check the banner as above. Connect the **mock owner**, sign `mirror.json` (4 calls: `udc.deploy_contract` twice, `adapter.set_rate_limits`, `adapter.set_rate_limits_enabled`). Record the tx.
Pass: the transaction succeeded on Voyager.

**3. Check the seats before.** Reads the chain and shows who holds each admin seat of the mock. Nothing is sent.
```bash
# T1
npm run verify -- --expect before
```
Pass: the `MAINNET REHEARSAL:` line, then `15/15 checks passed`; `adapter owner` and `endpoint delegate` show the mock owner.

**4. Simulate the timelock deploy.** A dry run: checks the build and the vault, and prints the address the timelock will get. Nothing is sent. The key isn't echoed.
```bash
# T1 only
export DEPLOYER_ADDRESS=<DEPLOYER_ADDRESS>
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY
npm run deploy -- --min-delay 600
```
Pass: `(matches reviewed build)`, `600s (10m)`, `Timelock address <TIMELOCK>`, then `Real 72h address … (not this one)`: a different address, the one the real handover will use with this vault. Then `Simulated        deploy  ok`, `Simulation only`. There is no `declare` line: the class is already declared on mainnet (transaction `0x4e65db39bc461f4f69b83f04a3e3c95ff2e8d67a724a44cd48743c22ea962ca`).

**5. Deploy the timelock.** Deploys the timelock from the reviewed class, which is already declared on mainnet, with the vault as proposer, canceller and executor, and the timelock as its own admin. The deployer gets no rights.
```bash
# T1
npm run deploy -- --send --min-delay 600
unset DEPLOYER_PRIVATE_KEY DEPLOYER_ADDRESS
```
Pass: `Deploy tx`, all six `Checks` `true`, then `Timelock at <TIMELOCK>`, the same address as step 4.

**6. Confirm the timelock.** Checks it is the reviewed contract, at the address that follows from your vault and the 600s delay, with the right roles. No seat has moved yet. Export in T1 and T2, and restart the page.
```bash
# T1 and T2
export SOLV_TIMELOCK=<TIMELOCK>
# T1
npm run verify -- --expect before
# T2: Ctrl+C, then
npm run sign
```
Pass: `INFO  timelock min delay 600s (rehearsal)`, `PASS  timelock address = deployed for multisig` and `26/26 checks passed`. The page banner lists `timelock` and `multisig`.

**7. The vault schedules the readiness op.** A harmless call that proves the vault, its approval policy, the extension and the page can operate the timelock before anything irreversible. The handover script refuses to continue until it is pending.
```bash
# T1
npm run op -- ops/readiness.json
```
Reload the page. Connect the **vault** (Fordefi), sign `op-readiness.json` with action `schedule`, collect the approvals. Re-run the `op` command in T1.
Pass: `status        scheduled, executable from <time>`.

**8. Pre-flight and simulate the handover.** Runs the safety checks, builds the 7 calls into `migration.json`, and simulates them as the mock owner against live mainnet. Nothing is sent.
```bash
# T1
npm run migration -- --simulate
```
Pass: `Timelock … checked`, 7 calls listed, `Simulation against mainnet-rehearsal: succeeded.`

**9. The mock owner signs the handover.** The one transaction that moves every seat of the mock from the owner to the timelock and gives the vault the pause role. All 7 calls succeed or none do. Reload the page, **Disconnect**, connect the **mock owner**, sign `migration.json` (7 calls). Record the tx.
Pass: the transaction succeeded on Voyager.

**10. Check the seats after.** The same check as step 6, now expecting the timelock in every seat and the mock owner in none.
```bash
# T1
npm run verify -- --expect after
```
Pass: `26/26 checks passed (expecting state after migration)`.

**11. The old owner is refused.** Simulates the handover again as the mock owner. It must fail: that account has no powers left.
```bash
# T1
npm run migration -- --simulate
```
Pass: `Simulation REVERTED:` with `Caller is missing role`, exit code 1.

**12. Schedule a rate-limit change.** The normal way to change the bridge from now on: the vault schedules it, and it can run only after the delay. Do this before 13 and 14: they fit in the 10-minute wait.
```bash
# T1
npm run op -- ops/examples/raise-ethereum-outbound-limit.json
```
Page: vault, `op-raise-ethereum-outbound-limit.json`, action `schedule`. Re-run `op`.
Pass: `status        scheduled, executable from <T>`. Note `<T>`.

**13. Try to execute early.** Proves the delay is enforced. Immediately, same file, action `execute`, from the vault.
Pass: the change does not happen. Either Fordefi refuses it before sending, or it is sent and reverts on-chain with `Timelock: expected Ready op` (a small fee, nothing changes). In our own run with a Fordefi vault it was sent and reverted: the timelock enforces the delay, not Fordefi. Record which of the two you saw and what Fordefi showed. If it is sent, it must land before `<T>`.

**14. Pause and unpause during the wait.** The one instant power: the vault stops and restarts bridging on the mock without the timelock.
```bash
# T1
npm run pause-calls
sncast call --url $MAINNET_RPC --contract-address $MIRROR_ADAPTER --function is_paused
```
Pass so far: `PAUSE_MANAGER  held by multisig <VAULT>`. Reload the page, sign `pause.json` from the vault, then re-run the `sncast call`. Sign `unpause.json`, re-run it again.
Pass: `Response:     true` after the pause, `Response:     false` after the unpause.

**15. Execute after the delay.** The vault runs the scheduled change. After `<T>`: page, same file, action `execute`, from the vault.
```bash
# T1
npm run op -- ops/examples/raise-ethereum-outbound-limit.json
sncast call --url $MAINNET_RPC --contract-address $MIRROR_ADAPTER --function get_outbound_rate_limit --calldata 30101
```
Pass: `status        done`; `limit: 10000000000000000000_u128` (was `5000000000000000000_u128`).

**16. Cancel the readiness op.** Removes the harmless call from step 7, and shows a scheduled change can be withdrawn. Page: vault, `op-readiness.json`, action `cancel`. Re-run `npm run op -- ops/readiness.json`.
Pass: `status        not scheduled`. Cancel it; don't execute it.

**17. Final check.** The end state: the timelock holds every seat of the mock, and the vault holds only its timelock roles and pause.
```bash
# T1
npm run verify -- --expect after
```
Pass: `26/26 checks passed`. Stop the page with Ctrl+C in T2. Send us the results below.

## Results (Solv fills in)

Addresses: mock adapter `____`, mock token `____`, mock owner `____`, vault (policy) `____`, deployer `____`, timelock `____`.

| # | Step | Expected | Result | Tx |
|---|---|---|---|---|
| 2 | Mock owner deploys the mock | Succeeded | | |
| 3 | verify before | 15/15 | | — |
| 5 | Deploy timelock | All checks `true` | | |
| 6 | verify before, with timelock | 26/26 | | — |
| 7 | Vault schedules readiness op | Scheduled | | |
| 8 | Simulate handover | Succeeded | | — |
| 9 | Mock owner signs handover | Succeeded | | |
| 10 | verify after | 26/26 | | — |
| 11 | Old owner re-simulates | Reverted, `Caller is missing role` | | — |
| 12 | Schedule rate-limit change | Scheduled, executable from T | | |
| 13 | Execute before T | Refused by Fordefi, or sent and reverted | | |
| 14 | Pause, unpause | `true`, then `false` | | |
| 15 | Execute after T | Limit 5 → 10, op `done` | | |
| 16 | Cancel readiness op | `not scheduled` | | |
| 17 | verify after | 26/26 | | — |

Fordefi notes (these go into [MAINNET.md](MAINNET.md)): how a request from the page appears in Fordefi; who approved and how; whether the page showed a transaction hash; what happened on the early execute (step 13); anything that differed from this runbook.

## Troubleshooting

| Message | Fix |
|---|---|
| `npm error enoent Could not read package.json` / `ENOENT … contract_class.json` | Run scripts from `scripts/`; run `scarb build` at the repo root |
| `NETWORK=mainnet-rehearsal needs the mock's addresses; missing …` | Paste the `export` line `npm run mirror` printed into this terminal (step 2) |
| `MIRROR_OWNER … is not a deployed account on mainnet-rehearsal. Activate it first.` | Deploy the account from its wallet first (usually its first transaction), or fix the address |
| `… is Solv's real mainnet … A rehearsal must use the mock's addresses.` | A `MIRROR_*` variable holds a real address. Use the mock's, from step 2 |
| `Already deployed. Adapter owner now …` from `npm run mirror` | This run's mock exists. To reuse it, export the line printed; for a fresh one, a new `MIRROR_RUN` |
| `No contract deployed at SOLV_MULTISIG …` | Activate the vault in Fordefi, or fix the address |
| `A rehearsal deploys its own timelock: pass --min-delay …` | Add `--min-delay 600` |
| `SOLV_TIMELOCK … is the 72h timelock for this multisig, the one for the real handover.` | Export the rehearsal timelock from step 5 instead |
| `readiness op … is not pending: the multisig must schedule ops/readiness.json first` | Do step 7 and collect the approvals. If `op` says `status done`, tell us |
| Page: `This file was built for NETWORK=…` | The file comes from a terminal set up for another mode. Rebuild it in T1 with the rehearsal exports |
| Page: `A call goes to Solv's real …` | Stop and tell us: no rehearsal file should do that |
| Page: `The connected account isn't the multisig (…)` / `… isn't the owner (…)` / `The wallet's selected account changed to …` | **Disconnect**, select the right account in the wallet, **Connect**, sign again (for `mirror.json`, `The connected account isn't the file's signer (…)`) |
| Page: `The wallet is on sepolia, but this page is set up for mainnet.` | Switch the wallet to mainnet, reconnect |
| `Timelock: expected Ready op` | Executed before `<T>` (expected only in step 13). Wait, re-run `op` |
| `npm run sign` fails with `EADDRINUSE` | `export SIGN_PORT=5175`, restart, open that port |

## What differs from the real run

| | Rehearsal | Real handover ([MAINNET.md](MAINNET.md)) |
|---|---|---|
| `NETWORK` | `mainnet-rehearsal` | `mainnet`; any `MIRROR_*` variable left in the terminal stops every script |
| Adapter, token, owner | The mock, from `MIRROR_*`, deployed in step 2 | Solv's, fixed in `config.ts` |
| Owner wallet | Any account you hold | The current owner, an Argent account |
| Delay | 600s via `--min-delay` | 72h; `--min-delay` is refused |
| Delay check | `migration` and `verify` accept any delay | Both require exactly 259200s |
| `verify` with a timelock | 26 checks | 27 checks (one more for the delay) |
| Timelock address | Commits to 600s: never the real one | Commits to 72h |
| Timelock class | Already declared on mainnet: no declare line | The same |
| Page | Amber banner; box 4 `Mainnet rehearsal: …` | Red banner; box 4 `Mainnet: this transaction is real.` |
| Pause | Sent: the vault pauses and unpauses the mock (step 14) | Only checked with `pause-calls`. Nothing is paused |
| A change through the timelock | Steps 12, 13 and 15, within the call | After the handover, as the first operation (MAINNET.md section 7) |
| Execute | After ~10 minutes | After 72h or more |
| Attempts | Repeatable with a new `MIRROR_RUN` | One shot |

## Changing the setup

| Change | How |
|---|---|
| Delay | `npm run deploy -- --min-delay <seconds>` in steps 4 and 5. Not 259200. Keep it long enough for steps 13–14 |
| Vault | Export the new `SOLV_MULTISIG` in T1 and T2 before step 4, restart the page. It must be activated and not the mock owner |
| Timelock address | Follows from the class, the delay and the vault only. A new delay or vault gives a new address; the same pair gives the same one |
| Repeat a rehearsal | Step 2 with a new `MIRROR_RUN`, and export the new line. With the same vault and delay, `deploy` prints `Already deployed with this configuration.` and reuses the timelock, which works only if its readiness op was cancelled, not executed. For a fresh timelock, change the delay (e.g. `--min-delay 601`) |
| Deploy the mock from another account | `export MIRROR_DEPLOYER=<ACCOUNT>` before step 2. `mirror.json` then also hands every seat to `MIRROR_OWNER` (10 calls), and that account signs it |
| RPC | `export STARKNET_RPC_URL=<url>`. Scripts stop if it serves another chain. `sncast` uses `$MAINNET_RPC` |
| Page port | `export SIGN_PORT=<port>` before `npm run sign`, open `http://localhost:<port>` |
