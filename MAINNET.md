# Solv mainnet runbook: timelock handover

**Private.** It describes how SolvBTC's Starknet admin seats move, before that is public.

This is the runbook for the real handover on Starknet mainnet. It follows the Sepolia rehearsal ([REHEARSAL.md](REHEARSAL.md)) step for step where it can, and says where mainnet differs. You create the multisig, deploy the timelock, and the current owner signs one transaction that moves every admin seat to the timelock. That transaction cannot be repeated or undone: read the whole document before the day, and settle the decisions in section 3 first.

Wallet: **Ready** (formerly Argent X), the wallet tested in the rehearsal, for both the multisig and the owner account.

Repo `robertkodra/solvbtc-starknet-timelock`, tag or commit **`<MAINNET_TAG>`** (to be agreed and filled in before the day; see 4.6). Commands run from `scripts/` unless stated.

**Status of the code:** not externally audited. Nothing in this document is an audit result or an approval.

## 1. What this is and what it changes

Today one single-key account, the **owner** (`0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c`), holds all four admin seats of SolvBTC's LayerZero OFT on Starknet. After the handover a 72h OpenZeppelin `TimelockController` holds them, and Solv's multisig operates the timelock.

| Seat | What it controls | Before | After |
|---|---|---|---|
| Adapter `owner` | Rate limits, peers, fees, enforced options, message inspector, upgrades | Owner | Timelock |
| Adapter `DEFAULT_ADMIN_ROLE` | Granting and revoking the adapter's roles | Owner | Timelock |
| Adapter `PAUSE_MANAGER_ROLE` | Pause and unpause bridging | Nobody | Multisig, instant (no delay) |
| LayerZero endpoint delegate | The adapter's libraries and DVNs on LayerZero's endpoint; skip, clear, nilify, burn messages | Owner | Timelock |
| Token governance admin | Appointing the token's upgrade governors | Owner | Timelock |
| Timelock proposer, canceller, executor | Scheduling, cancelling and running changes | — | Multisig |
| Timelock admin | Changing the timelock's own roles and delay | — | The timelock itself |

The contracts involved on mainnet, fixed in [scripts/src/config.ts](scripts/src/config.ts) (they cannot be overridden by environment variables):

| Contract | Address |
|---|---|
| Adapter (LayerZero `OFTMintBurnAdapter`) | `0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9` |
| Token (SolvBTC) | `0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68` |
| LayerZero endpoint | `0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68` |
| Current owner | `0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c` |

**What does not change:** LayerZero's contracts (the adapter and endpoint keep their code and addresses; the timelock takes over seats they already have), the token contract, every holder's balance, the peers, DVNs, libraries and rate limits as they are at the moment of the handover, and bridging itself. Users notice nothing. What changes is who can change the setup, and how fast: after the handover every change waits at least 72h, except pause and unpause.

## 2. What is different from the rehearsal

| | Rehearsal (Sepolia) | Mainnet |
|---|---|---|
| Test copy | Deployed in step 2 (`sepolia-mirror`) | None. The real adapter, token and owner are fixed in `config.ts`; `MIRROR_*` are ignored |
| Delay | 600s via `--min-delay` | 72h (259200s), fixed. `deploy -- --min-delay` is refused: `--min-delay is for testnet rehearsals only.` |
| Delay check | `migration` and `verify` accept any delay | Both require exactly 259200s. `verify` has one more row, so it shows 27 checks where the rehearsal showed 26 |
| Timelock class | Already declared | Not declared on mainnet yet (checked read-only): `deploy` declares it first, so its simulation shows a `declare` line and the send prints a `Declare tx` |
| Handover | Page, or `migration --send` | Page (or `sncast` with `migration.toml`). `migration --send` is refused: `On mainnet the owner signs scripts/out/migration.json (wallet) or migration.toml (sncast). --send is for Sepolia rehearsals.` |
| Signing page | Box 4 says `Network and signer match.` | Box 4 always shows the warning `Mainnet: this transaction is real.`, so `Network and signer match.` never appears (see 5.0) |
| Waiting | ~10 minutes | 72h or more for every change through the timelock |
| Attempts | Repeatable with a new mirror | One shot. The owner gives up its seats in the same transaction that hands them over |

## 3. Decisions to settle before the day

This document assumes the code as it is today, at `<MAINNET_TAG>`. Any change to the contract means a new class hash, new tests, a new build to review and a new Sepolia rehearsal before mainnet. Changes to the scripts alone mean re-running the tests and at least the read-only steps of the rehearsal.

Each point below must be decided before the handover, because after it the only way to change anything is a 72h operation scheduled by the multisig, and some of these cannot be added later at all.

### 3.1 External audit

**What:** the timelock contract, the scripts that build the handover, and this procedure have been reviewed internally and tested (unit tests, mainnet-fork tests, a full Sepolia rehearsal), but not audited externally. Solv considers an audit mandatory; none has happened.

**Why it matters:** the handover is irreversible and gives the timelock every admin seat. A flaw in the contract's configuration, the 7 calls, or the address check would be permanent.

**Why before:** after the handover, fixing a finding means a 72h operation at best, and nothing at worst if the finding locks the multisig out. Auditor: `<AUDITOR>`. Scope, report and sign-off: `<AUDIT_REPORT_LINK>`. If the audit changes the contract, the address, the class hash and every step of this document must be checked again.

### 3.2 A floor on the delay

**What:** Solv asked for a floor so the delay can never go below 72h. Today the timelock is OpenZeppelin's unmodified component: it can change its own delay to any value, including 0, through `update_delay`, scheduled by the multisig and waiting the current delay (72h). `migration` and `verify` check for exactly 72h, but only at the time they run.

**Why it matters:** without a floor, a compromised or mistaken multisig can schedule `update_delay(0)`, wait 72h, and from then on make changes instantly. The 72h wait and public `CallScheduled` event give everyone time to see and cancel it, but only if someone is watching and able to cancel (see 3.3 and 4.5).

**Why before:** a floor is a contract change: new code, new class hash, new address, new tests, new rehearsal. It cannot be added to a deployed timelock; adding it later means deploying a new timelock and moving every seat again through a 72h operation.

### 3.3 Who else holds a role

**What:** today the multisig alone is proposer, canceller and executor on the timelock, and alone holds the adapter's pause role. Open questions: does an independent party also get the canceller role (to stop a bad scheduled change) or the pause role (to stop bridging in an emergency)? Is there a second proposer?

**Why it matters:** the multisig is a single point of failure in both directions.
- If it is compromised, nobody else can cancel what it schedules, and its changes go through after 72h.
- If it is lost (signers lose keys, threshold no longer reachable), or it renounces its proposer role, nobody can ever schedule anything again. Every seat (adapter owner, admin, LayerZero delegate, token governance) is then locked permanently: no rate-limit changes, no DVN changes, no upgrades, no way back.

**Why before:** roles can be added after the handover only through a 72h operation that the multisig itself schedules, so this is possible later only while the multisig works. The scripts as they are deploy the timelock with the multisig as sole proposer and executor (the address commits to that, see step 4), and the handover grants the pause role to the multisig only. Granting extra roles at deploy time changes the constructor arguments, the address, and the checks in `deploy`, `migration` and `verify`: a script change. Granting them in the handover changes the 7 calls: also a script change. Either way, rehearse it on Sepolia first. If the decision is to add roles after the handover, put that operation first in section 7, and schedule it the same day.

Decision record: audit `<DECISION_3_1>`; delay floor `<DECISION_3_2>`; extra canceller, pauser or proposer `<DECISION_3_3>`.

## 4. What to prepare in the days before

### 4.1 The mainnet multisig

- A Ready multisig on Starknet mainnet: `<SOLV_MAINNET_MULTISIG>`, threshold `<THRESHOLD>` of `<SIGNER_COUNT>` signers (`<SIGNERS>`).
- Deployed on-chain (Ready usually deploys it with its first transaction). `deploy` and `migration` refuse an address with no contract.
- Not the owner account. `migration` refuses `SOLV_MULTISIG is the current owner`.
- **Every signer proven:** a test transaction from the multisig (for example sending a small amount of STRK to itself or another account) that each signer confirms in turn, so each signer's wallet, device and confirmation flow is known to work. Then one that reaches the threshold and is executed.
- STRK on the multisig for about 4 transactions (readiness schedule and cancel; schedule and execute of the first operation in section 7) and for later operations.
- The threshold is one the signers can always reach. Above the number of signers who can still sign, the multisig freezes, and with it the timelock and every seat (see 3.3).

The timelock address follows from this multisig address, so fix the multisig before anything else and do not change it afterwards.

### 4.2 The owner account in Ready

- The current owner `0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c` is usable in Ready, in the browser, on the machine that will sign the handover. (On-chain it is an Argent account, class `0x036078334509b514626504edc9fb252328d1a240e4e948bef8d0c08dff45927f`, with no guardian.)
- It holds STRK for one transaction of 7 calls, with margin.
- Before the day, prove the account signs from that machine with a harmless transaction (for example sending a small amount of STRK to itself). Do not use it to test the signing page with `migration.json`.

### 4.3 A deployer account

- Any deployed mainnet account whose private key you can put in an environment variable. `npm run deploy` needs the key even to simulate. It declares the timelock class and deploys the timelock; it gets no rights on the timelock (step 5 checks it).
- STRK for the declare and the deploy. The simulation in step 4 prints the fee.
- The key stays on your machine: type it with `read -rs` (step 2), unset it after step 5. Never paste it into a file, a chat or the page. It must not be the owner or the multisig.

### 4.4 Last instant changes

Until the handover, the owner changes the adapter instantly. Afterwards, every change takes 72h. Make any change Solv already wants **before** the handover, from the owner, with the owner's own wallet or tooling (the scripts here build only timelock operations and the handover):

- **Inbound rate limits.** Read on mainnet at block 18,040,926: outbound to Ethereum (eid 30101) is limited to 5 SolvBTC per 86400s; inbound limits are switched off (`is_inbound_enabled` false; the inbound entry for eid 30101 is limit 0, window 0). If you want inbound limits, set and enable them now. [scripts/ops/examples/enable-inbound-rate-limit.json](scripts/ops/examples/enable-inbound-rate-limit.json) shows the two calls and their arguments (5 SolvBTC per 24h from Ethereum, both directions on); it is written as a timelock operation for after the handover, so before it the owner sends the same calls directly.
- **DVN configuration** on the endpoint (libraries, required and optional DVNs, confirmations), for every pathway.
- **Fees** and **enforced options**.
- **Peers** for any chain to be added soon.

Record what changed and the transactions in section 8. Then check again that the owner still holds every seat: step 3 (`15/15`; once `SOLV_TIMELOCK` is exported, the same command shows `27/27` as in step 6). If step 8 has already run, run it again.

### 4.5 Monitoring and on-call

- Watch the timelock (address from step 6) for its events: `CallScheduled` (a change was scheduled, with the calls), `CallExecuted`, `CallCancelled`, `CallSalt`, `MinDelayChanged`, and role changes. Any `CallScheduled` that nobody expected must be investigated within the 72h.
- Watch the adapter for pause and unpause, and for role grants or revokes.
- Someone on call who can get the multisig to its threshold to **cancel** a scheduled change, or **pause** bridging, within hours: `<ON_CALL>`.
- Know how to read a scheduled operation: `npm run op -- <spec>` prints its status (section 7).

### 4.6 Toolchain and code

| Tool | Version |
|---|---|
| Scarb | 2.21.0 (another version gives another class hash, and `deploy` refuses it) |
| Starknet Foundry (`sncast`) | 0.64.1 |
| Node | 22 or later |
| Browser | Ready extension holding the owner account and the multisig, on mainnet |

Code: tag or commit `<MAINNET_TAG>`, agreed between us and you before the day. Both sides check that the commit hash the tag points to is the same. Use a **fresh clone** in a new folder, not the rehearsal checkout: its `scripts/out/` holds Sepolia files that the signing page would list.

### 4.7 People and timing

- Who runs T1 and T2: `<OPERATOR>`. Who holds the owner account: `<OWNER_HOLDER>`. Multisig signers available on the day: `<SIGNERS_ON_CALL>`.
- Day of the handover: `<DATE_UTC>`. We are on the call.
- The readiness op (step 7) only needs to be scheduled, not executable, so the handover can follow within minutes. Plan steps 1 to 8 on the day before and steps 8 to 15 on the day. New terminals on the day need the exports again, in T1 and T2, from the same `scripts/` folder: the `# T1 and T2` block of step 2 and `SOLV_TIMELOCK` from step 6 (not the deployer key, which is no longer needed).

## 5. Steps

### 5.0 How the terminals and the signing page work

Use two terminals in `scripts/`: **T1** for every script, **T2** only for the signing page (`npm run sign`). Each terminal has its own variables, so T2 needs the same exports as T1. Every command block starts with a comment saying where it runs. The page reads its variables when it starts: after a new export, stop it (Ctrl+C) and start it again. It lists `scripts/out/` once per page load: after a new file appears, reload the page.

What the page shows on mainnet:
- The banner at the top says `Network: mainnet`, in red, followed by the addresses it knows: `adapter`, `token`, `endpoint`, `owner`, and, once exported, `timelock` and `multisig`. Check them against section 1 and section 8. If `timelock` or `multisig` is missing, T2 lacks that export: stop, export, restart.
- Box 4 always shows the warning `Mainnet: this transaction is real.`. On mainnet, that warning alone is the pass: it means the network and the signer match. Any other line in box 4 means stop. For example `The connected account isn't the multisig (…). The transaction will most likely fail.` or `The wallet is on sepolia, but this page is set up for mainnet.` (which also disables the button).
- **Sign with wallet** opens a browser confirmation, `Ask the wallet to sign this?`, with a line starting `MAINNET:` that names the file, the action, the number of calls and the account. Then Ready shows the transaction: check the contract and function names there too.
- After the wallet accepts it, the page shows `Submitted to the wallet.` and a Voyager link to the transaction.

To sign: connect the wallet, click the file, pick the action, check box 4 as above, click **Sign with wallet**, confirm, approve in the wallet. For the multisig: one signer submits through the page, other signers confirm in Ready up to the threshold, then one clicks the wallet's own **Execute** to send it. That button sends whatever action was signed (`schedule`, `execute` or `cancel`). It is not the timelock's `execute` action.

To switch account: **Disconnect** on the page (it only forgets the account), select the other account in Ready, **Connect** again.

### Step 1. Install and build

Gets the agreed code, installs the toolchain, and builds the timelock contract locally, so the deploy can prove it is the reviewed build. Run from the folder you want the repo in, a new one. If you don't have asdf or Node 22, install them first as in [REHEARSAL.md](REHEARSAL.md) step 1.
```bash
# T1: get the code at the agreed tag
git clone https://github.com/robertkodra/solvbtc-starknet-timelock.git solvbtc-mainnet && cd solvbtc-mainnet && git checkout <MAINNET_TAG>
git rev-parse HEAD

# T1: install the toolchain (as in REHEARSAL.md step 1, skip what you have)
asdf plugin add scarb
asdf plugin add starknet-foundry
asdf install

# T1: check the versions, then build
scarb --version && sncast --version && node --version
scarb build && cd scripts && npm ci
```
Pass: `git rev-parse HEAD` prints the agreed commit hash; `scarb 2.21.0`, `sncast 0.64.1`, Node `v22` or later; the last line exits 0; `scripts/out/` does not exist yet.

### Step 2. Set the environment for mainnet

Points every script at mainnet and the multisig, and gives T1 the deployer key without echoing it.
```bash
# T1 and T2
export NETWORK=mainnet
export SOLV_MULTISIG=<SOLV_MAINNET_MULTISIG>
export MAINNET_RPC=https://mainnet.nodes.starknet.org/rpc/v0_10   # for sncast calls
```
```bash
# T1 only: the deployer (the key isn't echoed; type or paste it, then Enter)
export DEPLOYER_ADDRESS=<DEPLOYER_ADDRESS>
read -rs DEPLOYER_PRIVATE_KEY && export DEPLOYER_PRIVATE_KEY
```
The scripts use `https://mainnet.nodes.starknet.org/rpc/v0_10` unless you `export STARKNET_RPC_URL=<url>`. Every script stops if the RPC serves another chain than `NETWORK` (`… serves SN_SEPOLIA, but NETWORK is mainnet.`). Do not set `SOLV_TIMELOCK` yet.

Pass: `echo $NETWORK $SOLV_MULTISIG` shows `mainnet` and the multisig in both terminals, and the multisig matches 4.1.

### Step 3. Check the seats before

Reads the chain and shows who holds each admin seat. Nothing is sent.
```bash
# T1
npm run verify -- --expect before
```
Pass: `15/15 checks passed (expecting state before migration)`, every line `PASS`; `adapter owner` and `endpoint delegate` show `0x371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c` (the owner, without its leading zero).

Reading the output:
- `adapter owner`, `DEFAULT_ADMIN: current owner`: the owner runs the bridge and can grant roles.
- `PAUSE_MANAGER`, `RATE_LIMITER_MANAGER`, `FEE_MANAGER`, `UPGRADE_MANAGER` for the owner and the multisig: shortcut roles. Nobody holds them, so there is no way around the owner today, or around the timelock afterwards.
- `endpoint delegate`: the seat on LayerZero's endpoint that sets this bridge's DVNs and libraries and can skip or clear messages.
- `token governance admin`, `token upgrade governor`, `token upgrade delay`: who can appoint a token upgrader, that nobody is one, and that the token's own delay is 0 (so only the timelock may ever become one).

### Step 4. Simulate the timelock deploy, and agree on its address

A dry run: checks the build and the multisig, and prints the address the timelock will get. Nothing is sent.
```bash
# T1
npm run deploy
```
Pass, in this order:
- `Network          mainnet`
- `Class hash       0x72cadf4388cde1302e61cee493ec0a46986d5847d995fbfbc5261ba405a6939 (matches reviewed build)`
- `Min delay        259200s (72h)`
- `Multisig         <SOLV_MAINNET_MULTISIG> (proposer, canceller, executor)`
- `Timelock address <TIMELOCK>`: note it.
- `Simulated        declare ok, fee ~… STRK` and `Simulated        deploy  ok, fee ~… STRK`
- `Simulation only (~… STRK). Re-run with --send to broadcast.`

If someone has already declared the class, there is no `declare` line. If the address already holds the timelock (anyone can deploy the identical one, see below), you get `Already deployed with this configuration.` and the checks of step 5 instead: that is the same contract. Run the `unset` line of step 5, then continue at step 6.

**Why the address is known in advance.** The timelock is deployed through the Universal Deployer with the fixed salt `SOLV_TIMELOCK` and no deployer in the address. So its address follows from three things only: the class hash (the reviewed build), the multisig, and the 72h delay. Anyone who deploys it with the same three gets the same address and the same configuration; a different multisig or delay gives a different address. `migration` and `verify` recompute it instead of trusting `SOLV_TIMELOCK`.

**Both sides check it independently.** You and we each compute the address from the multisig alone, without a key or an RPC, and compare it with the line above:
```bash
# T1 (and we run the same on our side with the multisig you send us)
npx tsx -e 'import("./src/timelock.ts").then((m) => console.log(m.expectedTimelockAddress(259200, process.env.SOLV_MULTISIG)))'
```
Pass: the printed address equals `Timelock address` above, on both sides (leading zeros aside). Record it in section 8.

### Step 5. Deploy the timelock

Declares the class and deploys the timelock, with the multisig as proposer, canceller and executor and the timelock as its own admin. The deployer gets no rights.
```bash
# T1
npm run deploy -- --send
unset DEPLOYER_PRIVATE_KEY DEPLOYER_ADDRESS
```
Pass: `Declare tx` and `Deploy tx` lines, then `Checks` with all six `true` (`minDelay`, `proposer`, `canceller`, `executor`, `selfAdmin`, `deployerHasNoAdmin`), then `Timelock at <TIMELOCK>. Saved to scripts/out/deployment-mainnet.json`, the same address as step 4. Record both transactions.

### Step 6. Confirm the timelock and its address

Checks the deployed timelock is the reviewed contract, at the address that follows from the multisig and 72h, with the right roles. No seat has moved yet.
```bash
# T1 and T2
export SOLV_TIMELOCK=<TIMELOCK>
# T1
npm run verify -- --expect before
```
Pass: `27/27 checks passed (expecting state before migration)`, including:
- `PASS  timelock class hash = reviewed`
- `PASS  timelock min delay (seconds)` expected `259200`
- `PASS  timelock address = deployed for multisig`
- `PASS  timelock DEFAULT_ADMIN: itself`, and `PROPOSER`, `CANCELLER`, `EXECUTOR` for the multisig

Also open the timelock on Voyager and check its class hash is `0x072cadf4…6939`. We run the same `verify` on our side.

### Step 7. The multisig schedules the readiness op

A harmless call (the timelock reading its own delay) that proves the multisig's signers, the wallet and the page can operate the timelock before anything irreversible happens. `migration` refuses to continue until it is pending.
```bash
# T1
npm run op -- ops/readiness.json
```
Pass so far: `delay         259200s (72h)` and `status        not scheduled`.
```bash
# T2: needs every export above (steps 2 and 6). Leave it running until the end
npm run sign
```
Open `http://localhost:5174`. The banner must say `Network: mainnet` and list the multisig and the timelock (5.0). Connect the **multisig**, pick `op-readiness.json`, action `schedule`. Box 4 shows only `Mainnet: this transaction is real.`. Sign; signers confirm up to the threshold; one clicks Ready's **Execute**. Then:
```bash
# T1
npm run op -- ops/readiness.json
```
Pass: `status        scheduled, executable from <time>`, about 72h after the transaction. Do not execute it later: it only has to be pending, and step 14 cancels it.

### Step 8. Pre-flight and simulation against live mainnet

Runs the safety checks, builds the 7 calls into `migration.json` and `migration.toml`, and simulates them as the current owner against live mainnet. Nothing is sent. Run it the day before, again after any change in 4.4, and again just before step 10.
```bash
# T1
npm run migration -- --simulate
```
Pass:
- `Timelock <TIMELOCK> checked: reviewed class, 259200s delay, deployed for this multisig, self-administered. Multisig deployed and readiness op pending.`
- `Migration multicall, signed by the current owner 0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c:` and the 7 calls below
- `Simulation against mainnet: succeeded.`
- `Wrote scripts/out/migration.json (wallet calls) and scripts/out/migration.toml (sncast multicall run).`

If a check fails, it prints `Pre-flight check failed:` and the reasons, and writes nothing to sign (section 6).

**Read the 7 calls.** They run in this order, as one transaction. The owner keeps each seat until the timelock holds it.

| # | Contract | Call | What it does |
|---|---|---|---|
| 1 | adapter | `grant_role(0x0, <TIMELOCK>)` | Gives the timelock `DEFAULT_ADMIN_ROLE` |
| 2 | adapter | `grant_role(0x50415553455f4d414e414745525f524f4c45, <MULTISIG>)` | Gives the multisig `PAUSE_MANAGER_ROLE` (the hex is the text `PAUSE_MANAGER_ROLE`) |
| 3 | adapter | `set_delegate(<TIMELOCK>)` | Makes the timelock the adapter's delegate on LayerZero's endpoint |
| 4 | adapter | `transfer_ownership(<TIMELOCK>)` | Makes the timelock the adapter's owner. One step, no accept: this is why the pre-flight checks the address |
| 5 | adapter | `renounce_role(0x0, 0x0371d2d9…847c)` | The owner gives up `DEFAULT_ADMIN_ROLE` |
| 6 | token | `register_governance_admin(<TIMELOCK>)` | Makes the timelock a token governance admin |
| 7 | token | `remove_governance_admin(0x0371d2d9…847c)` | Removes the owner as governance admin (the token rejects `renounce` for this role) |

Check every `<TIMELOCK>` and `<MULTISIG>` in the output against section 8, character by character. We do the same from your output.

### Step 9. Go / no-go

Read through together on the call, right before step 10. Any "no" stops the handover until it is resolved.

- [ ] Section 3 decisions recorded; the audit status is what Solv requires for going ahead.
- [ ] The code is `<MAINNET_TAG>`; `git rev-parse HEAD` matches on both sides.
- [ ] Multisig address, threshold and signers as in 4.1; every signer proven.
- [ ] Timelock address computed independently by both sides (step 4) and equal to the deployed one.
- [ ] Step 6: `27/27 checks passed`.
- [ ] Step 7: readiness op `scheduled`.
- [ ] Step 8 re-run within the last minutes: `Simulation against mainnet: succeeded.`, and the 7 calls read.
- [ ] All last instant changes from 4.4 made and verified, or explicitly dropped.
- [ ] Monitoring live and on-call person named (4.5).
- [ ] The owner account is selected in Ready, on mainnet, with STRK.
- [ ] Page restarted after step 6 and reloaded after step 8; banner `Network: mainnet` lists the timelock and multisig as in section 8.
- [ ] Everyone agrees: go.

Pass: every box ticked. Record the time in section 8.

### Step 10. The owner signs the handover

The one transaction that moves every seat from the owner to the timelock and gives the multisig the pause role. All 7 calls succeed or none do.

Reload the page. **Disconnect** if the multisig is connected, select the **owner** in Ready, **Connect**. Click `migration.json`. Check:
- Box 3: `Handover multicall`, `7 calls in one transaction:`, in the order of step 8, with `timelock`, `multisig` and `owner` shown next to their addresses.
- Box 4: only `Mainnet: this transaction is real.`
- The confirmation's second line: `MAINNET: Handover multicall, sign, 7 calls, from 0x…` with the owner's address.
- Ready: 7 calls, to the adapter and the token, as above.

Approve once. Then open the Voyager link the page shows and wait until the transaction is accepted and its status is succeeded. Do not sign again while it is pending: check Voyager first.

Pass: the transaction succeeded on Voyager. Record it.

(`migration.toml` is the same 7 calls for `sncast multicall run`. It needs the owner's key in an sncast account, so use it only if that is how the owner key is already held; the page keeps the key in Ready.)

### Step 11. Check the seats after

The same check as step 6, now expecting the timelock in every seat and the owner in none.
```bash
# T1
npm run verify -- --expect after
```
Pass: `27/27 checks passed (expecting state after migration)`. In particular `adapter owner` and `endpoint delegate` show the timelock, `adapter DEFAULT_ADMIN: current owner` and `token governance admin: current owner` expect and get `false`, `adapter PAUSE_MANAGER: multisig` gets `true`.

### Step 12. The old owner is refused

Simulates the handover again as the old owner. It must fail: that account has no powers left. Nothing is sent, and no file is written when the simulation fails.
```bash
# T1
npm run migration -- --simulate
```
Pass: the pre-flight line as in step 8 (the readiness op is still pending), then `Simulation REVERTED:` with `Caller is missing role`, exit code 1.

### Step 13. Check the pause role

Writes the multisig's pause and unpause calls and confirms it holds the role. Nothing is sent, and bridging is not paused.
```bash
# T1
npm run pause-calls
```
Pass: `Paused now     no` and `PAUSE_MANAGER  held by multisig <SOLV_MAINNET_MULTISIG>`. Keep `pause.json` and `unpause.json`; section 7 says when to use them.

### Step 14. The multisig cancels the readiness op

Removes the harmless call from step 7, and proves the multisig can withdraw a scheduled change.

Page: **Disconnect**, select the **multisig** in Ready, **Connect**, pick `op-readiness.json`, action `cancel`. Box 4 shows only `Mainnet: this transaction is real.`. Sign; signers confirm; one clicks Ready's **Execute**. Then:
```bash
# T1
npm run op -- ops/readiness.json
```
Pass: `status        not scheduled`. Cancel it; don't execute it.

### Step 15. Final check

The end state: the timelock holds every seat, and the multisig holds only its timelock roles and pause.
```bash
# T1
npm run verify -- --expect after
```
Pass: `27/27 checks passed (expecting state after migration)`. Stop the page with Ctrl+C in T2. Fill in section 8 and send it to us.

## 6. If something goes wrong

### Before the owner signs

Nothing has moved. Stop, fix, and repeat from the step named.

| Message or situation | What it means | What to do |
|---|---|---|
| `Set DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY.` | T1 lacks the deployer variables | Step 2 in T1 |
| `Set SOLV_MULTISIG to the agreed multisig.` | `SOLV_MULTISIG` not exported | Step 2 |
| `No contract deployed at SOLV_MULTISIG …` | Wrong address, or the multisig is not deployed yet | Check the address; deploy the multisig from Ready |
| `Built class hash … != reviewed …` | Wrong Scarb version or changed sources | Step 1: Scarb 2.21.0, clean checkout of `<MAINNET_TAG>` |
| `--min-delay is for testnet rehearsals only.` | `--min-delay` on mainnet | Drop it; mainnet is always 72h |
| `Address taken by another class (…)` | Something else sits at the timelock address | Stop and contact us |
| `Simulation reverted:` in `deploy`, or an RPC error about fees or balance | The declare or deploy would fail as simulated | Check the deployer is deployed and holds STRK; otherwise stop and send us the output |
| `Set SOLV_TIMELOCK to the deployed timelock (or pass --dry-run).` | T1 lacks `SOLV_TIMELOCK` | Step 6 |
| `Pre-flight check failed:` `no contract deployed at SOLV_TIMELOCK` / `timelock class … is not the reviewed …` | `SOLV_TIMELOCK` is wrong | Export the address from step 5; do not sign anything |
| `Pre-flight check failed:` `min delay is …, expected 259200` / `SOLV_TIMELOCK is not the timelock deployed for this multisig and delay (expected …)` | The timelock or the multisig variable does not match | Check `SOLV_MULTISIG` and `SOLV_TIMELOCK` against section 8; do not sign anything |
| `Pre-flight check failed:` `multisig lacks …` / `timelock is not its own admin` | The timelock's roles changed since deployment | Stop and contact us |
| `Pre-flight check failed:` `SOLV_MULTISIG is the current owner` | The multisig variable is the owner | Fix `SOLV_MULTISIG` |
| `Pre-flight check failed:` `readiness op … is not pending: the multisig must schedule ops/readiness.json first` | Step 7 not done, not confirmed up to the threshold, or already cancelled or executed | Do step 7 and collect all confirmations. If `op` says `status done`, tell us |
| `Simulation REVERTED:` in step 8 | The owner no longer holds a seat, or the setup changed | Run step 3; stop and contact us |
| `… serves SN_SEPOLIA, but NETWORK is mainnet.` | `STARKNET_RPC_URL` points to Sepolia | Unset it or point it to a mainnet RPC |
| Page banner says `Network: sepolia`, or lacks `timelock`/`multisig` | T2 lacks the exports | Export in T2, restart `npm run sign` |
| Box 4: `The connected account isn't the owner (…)` / `… isn't the multisig (…)`, or `The wallet's selected account changed to …` | Wrong account selected in Ready | **Disconnect**, select the right account, **Connect** |
| Box 4: `The wallet is on sepolia, but this page is set up for mainnet.` | Ready is on Sepolia | Switch Ready to mainnet, reconnect |
| `Wallet error: An error occurred (UNKNOWN_ERROR)` | The account selected in Ready differs from the page's | Disconnect, select, connect, sign again |
| `npm run sign` fails with `EADDRINUSE` | Port in use (often the rehearsal's page) | Stop the other page, or `export SIGN_PORT=5175` and open that port |

### If the handover transaction fails

The 7 calls are one transaction: if it reverts, **none** of them took effect, and the owner still holds every seat. Do not sign again straight away.

1. Read the revert reason on Voyager.
2. Run step 3 with `SOLV_TIMELOCK` set (`npm run verify -- --expect before`): it should still pass `27/27`. If it does not, stop and contact us before anything else.
3. Fix the cause (for example STRK on the owner), run step 8 again, and only sign again after it says `succeeded`.

If the transaction is still pending, wait and watch Voyager; do not sign a second one. If a second one is sent after the first succeeded, it reverts with no effect (the owner no longer has the roles) and costs only its fee.

### After the handover

Every seat is in the timelock. Only the multisig can act, and only through 72h operations, except pause.

| Situation | What to do |
|---|---|
| A bridge incident (exploit, wrong messages, DVN problem) | **Pause**: the only instant action. `npm run pause-calls`, the multisig signs `pause.json`. Bridging (sends and receives) stops. The fix itself is a 72h operation; `unpause.json` restarts bridging |
| An unexpected `CallScheduled` on the timelock | Find the operation id in the event. If it is not one the multisig intended, the multisig cancels it (`cancel` action of its `op-*.json`, or a `cancel(<id>)` call) before it becomes executable. If the multisig itself may be compromised, pause, and see 3.3 |
| A change scheduled with a mistake | Cancel it, fix the spec, schedule again (a new 72h) |
| `verify --expect after` shows a FAIL | Stop and contact us. After a deliberate delay or multisig change, the address row (and the delay row) are expected to FAIL; see section 7 |
| A signer loses their key | Replace the signer in Ready while the threshold can still be reached (section 7). Do it at once |
| The multisig can no longer reach its threshold | Nothing can be scheduled, cancelled or paused again, and every seat is locked permanently. This is why 3.3 matters |
| Wrong state that a change would fix, but the change is urgent | There is no faster path than 72h, by design. Pause if users are at risk, then schedule the fix |

## 7. After the handover

### Making a change

Every change to the adapter, the endpoint configuration, the token's governance or the timelock itself goes through the timelock. The flow:

1. Write an operation spec: `{ "description", "calls": [{ "to", "entrypoint", "args" }] }`, where `to` is `adapter`, `token`, `endpoint`, `timelock` or an address. Use named `args` (enums as `{ "$enum": "Variant" }`) or raw `calldata`. `salt`, `predecessor` and `delay` are optional; a `delay` below 72h is refused. Copy from [scripts/ops/examples](scripts/ops/examples). Several calls run as one `schedule_batch`/`execute_batch`. LayerZero tooling that sends transactions directly (wiring, DVN config) must instead go through a spec, using `calldata`.
2. Build it (with `NETWORK`, `SOLV_MULTISIG` and `SOLV_TIMELOCK` exported as in steps 2 and 6):
   ```bash
   # T1
   npm run op -- <spec.json>
   ```
   It prints the operation id, `delay         259200s (72h)` and the status, and writes `scripts/out/op-<name>.json`.
3. **Schedule:** page, multisig, `op-<name>.json`, action `schedule`. The page shows under "What the timelock will run once the delay has passed" the calls themselves: check them. Signers confirm up to the threshold, one clicks Ready's **Execute**. Re-run `op`: `status        scheduled, executable from <T>`.
4. **Wait** at least 72h. Monitoring sees the `CallScheduled` event; this is the window for anyone to object and the multisig to cancel.
5. **Execute:** after `<T>`, same file, action `execute`. Before `<T>`, Ready refuses before sending, with `argent/multicall-failed` wrapping `Timelock: expected Ready op` (as seen in the rehearsal). Re-run `op`: `status        done`.

### Cancel

Run `npm run op -- <same spec>` (same `salt`), sign action `cancel` from the multisig. `status        not scheduled` confirms it. A cancelled operation can be scheduled again (a new 72h).

### Pause and unpause

Instant, no timelock: `npm run pause-calls`, the multisig signs `pause.json`. `unpause.json` undoes it. Pause stops bridging (sends and receives) only; the timelock and scheduled operations keep working. The same role pauses and unpauses. Check with:
```bash
# T1
sncast call --url $MAINNET_RPC --contract-address 0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9 --function is_paused
```
`Response: true` when paused, `Response: false` when not.

### Recommended first change: prove the 72h path

Before the first real change, run a harmless one end to end on mainnet, so the multisig has scheduled, waited and executed through the timelock once. Use a copy of the readiness op with its own salt, which only reads the delay:
```json
{
  "description": "First mainnet operation: prove schedule, 72h wait and execute",
  "salt": "0x1",
  "calls": [{ "to": "timelock", "entrypoint": "get_min_delay", "args": {} }]
}
```
Save it as `scripts/ops/first-op.json`, then `npm run op -- ops/first-op.json`, schedule, try `execute` once early (Ready must refuse), and execute after `<T>`. Pass: `status        done`, and `npm run verify -- --expect after` still `27/27`. If section 3.3 decided to add roles after the handover, that operation comes first instead, and serves the same purpose.

### Other changes

For **changing the delay** and **replacing or adding a multisig**, use the specs in the "Changing the setup" section of [REHEARSAL.md](REHEARSAL.md) ("After the handover"); they are the same on mainnet. Multisig signers and threshold are changed in Ready, without the timelock, as described there.

Warnings that apply on mainnet:
- **Delay.** `update_delay` waits the current 72h itself. `0` removes the protection entirely; anything below 72h breaks what Solv asked for in 3.2, and `migration` and `verify` will report it. A very large value makes every later change, including undoing it, wait that long.
- **Multisig swap.** If the new address is wrong or not a working multisig, nobody can use the timelock again, permanently. Check it is deployed and its signers can sign (4.1) before scheduling. Never revoke without granting in the same batch. Afterwards `verify` FAILs `timelock address = deployed for multisig` (it records the multisig and delay at deployment): expected. Export the new `SOLV_MULTISIG` everywhere, and restart the page.
- **Threshold.** A threshold above the number of signers who can still sign freezes the multisig, and with it the timelock and every seat.
- **Never** grant `RATE_LIMITER_MANAGER_ROLE`, `FEE_MANAGER_ROLE` or `UPGRADE_MANAGER_ROLE` on the adapter, or token upgrade governor, to anyone but the timelock: the holder could act without the delay (the token's own upgrade delay is 0). `verify` checks the owner and the multisig for these.
- **Never** grant `EXECUTOR_ROLE` to the zero address (it would let anyone execute) or renounce the multisig's proposer role (see 3.3).

## 8. Results (Solv fills in)

Voyager links: `https://voyager.online/tx/<hash>` and `https://voyager.online/contract/<address>`.

| Item | Value |
|---|---|
| Repo tag and commit | `<MAINNET_TAG>` / `____` |
| Adapter | `0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9` |
| Token | `0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68` |
| Endpoint | `0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68` |
| Old owner | `0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c` |
| Multisig (threshold, signers) | `____` (`__` of `__`) |
| Deployer | `____` |
| Timelock, computed by Solv (step 4) | `____` |
| Timelock, computed by us (step 4) | `____` |
| Timelock, deployed (step 5) | `____` |

| # | Step | Expected | Result | Tx |
|---|---|---|---|---|
| 4.4 | Last instant changes by the owner | As planned, or none | | |
| 3 | verify before | 15/15 | | — |
| 4 | Simulate deploy; addresses agree | Simulation only; three equal addresses | | — |
| 5 | Declare and deploy timelock | All checks `true` | | declare: / deploy: |
| 6 | verify before, with timelock | 27/27 | | — |
| 7 | Schedule readiness op | Scheduled, executable from ___ | | |
| 8 | Pre-flight and simulate | Succeeded | | — |
| 9 | Go / no-go | Go, at ___ UTC | | — |
| 10 | Owner signs handover | Succeeded | | |
| 11 | verify after | 27/27 | | — |
| 12 | Old owner re-simulates | Reverted, `Caller is missing role` | | — |
| 13 | pause-calls | Not paused; role held by multisig | | — |
| 14 | Cancel readiness op | `not scheduled` | | |
| 15 | verify after | 27/27 | | — |
| 7 | First operation scheduled | Executable from ___ | | |
| 7 | First operation executed | `done`; verify 27/27 | | |

Wallet notes:
