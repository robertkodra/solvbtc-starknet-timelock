// Builds the one-shot migration the current owner signs: every seat moves to the timelock in a
// single multicall, so there is no moment where only some of them have moved.
//
//   SOLV_TIMELOCK=0x... SOLV_MULTISIG=0x... npm run migration -- --simulate
//   npm run migration -- --dry-run   (placeholders allowed, no checks; simulates; writes the
//                                     .dry-run.json replayed by tests/test_script_payloads.cairo)
//   NETWORK=sepolia ... OWNER_PRIVATE_KEY=0x... npm run migration -- --send   (Sepolia only)
//
// On mainnet, rehearsal or real, the owner signs scripts/out/migration.json in their wallet, or
// migration.toml with `sncast multicall run`; their key never goes into an environment variable.
import fs from "node:fs";
import { parseArgs } from "node:util";
import { Account, TransactionType, shortString, stark, type Call } from "starknet";
import {
  ADAPTER,
  CURRENT_OWNER,
  EXPECTED_TIMELOCK_CLASS_HASH,
  MIN_DELAY,
  MULTISIG,
  NETWORK,
  REHEARSAL,
  Roles,
  TIMELOCK,
  TOKEN,
  isPlaceholder,
} from "./config.js";
import { call, callBool, classHashAt, provider, sameAddress } from "./chain.js";
import { expectedTimelockAddress, readinessOperationId } from "./timelock.js";

const { values } = parseArgs({
  options: {
    simulate: { type: "boolean" },
    "dry-run": { type: "boolean" },
    send: { type: "boolean" },
  },
});
const dryRun = values["dry-run"] ?? false;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const timelock =
  TIMELOCK ?? (dryRun ? shortString.encodeShortString("SOLV_TIMELOCK_PLACEHOLDER") : undefined);
if (!timelock) fail("Set SOLV_TIMELOCK to the deployed timelock (or pass --dry-run).");
if (isPlaceholder(MULTISIG) && !dryRun) fail("Set SOLV_MULTISIG to Solv's multisig (or pass --dry-run).");
if (values.send && dryRun) fail("--send and --dry-run don't mix.");
if (values.send && NETWORK !== "sepolia") {
  fail("On mainnet the owner signs scripts/out/migration.json (wallet) or migration.toml (sncast). --send is for Sepolia rehearsals.");
}
const ownerKey = process.env.OWNER_PRIVATE_KEY;
if (values.send && !ownerKey) fail("--send signs as the current owner: set OWNER_PRIVATE_KEY.");

// Ownership moves in one step with no accept, so a wrong address can't be undone. Before
// producing anything to sign, check the timelock is the one deployed for this multisig and
// delay, that the multisig is real, and that its signers can operate the timelock.
async function checkSetup(timelock: string): Promise<string[]> {
  const deployed = await classHashAt(timelock);
  if (!deployed) return ["no contract deployed at SOLV_TIMELOCK"];
  if (BigInt(deployed) !== BigInt(EXPECTED_TIMELOCK_CLASS_HASH)) {
    return [`timelock class ${deployed} is not the reviewed ${EXPECTED_TIMELOCK_CLASS_HASH}`];
  }

  const problems: string[] = [];
  const delay = BigInt((await call(timelock, "get_min_delay"))[0]);
  // Rehearsals may use a shorter delay; the real handover must be exactly 72h.
  if (!REHEARSAL && delay !== BigInt(MIN_DELAY)) problems.push(`min delay is ${delay}, expected ${MIN_DELAY}`);
  // Role holders can't be enumerated, but the address commits to the constructor arguments: if
  // it matches, the multisig is the only proposer and executor and there is no outside admin.
  const expected = expectedTimelockAddress(delay, MULTISIG);
  if (!sameAddress(timelock, expected)) {
    problems.push(`SOLV_TIMELOCK is not the timelock deployed for this multisig and delay (expected ${expected})`);
  }
  // Since deployment, roles can only have changed through the timelock itself.
  for (const role of ["PROPOSER", "CANCELLER", "EXECUTOR"] as const) {
    if (!(await callBool(timelock, "has_role", [Roles[role], MULTISIG]))) problems.push(`multisig lacks ${role}`);
  }
  if (!(await callBool(timelock, "has_role", [Roles.DEFAULT_ADMIN, timelock]))) problems.push("timelock is not its own admin");

  if (!(await classHashAt(MULTISIG))) problems.push("no contract deployed at SOLV_MULTISIG");
  if (sameAddress(MULTISIG, CURRENT_OWNER)) problems.push("SOLV_MULTISIG is the current owner");
  const readiness = readinessOperationId(timelock);
  if (!(await callBool(timelock, "is_operation_pending", [readiness]))) {
    problems.push(`readiness op ${readiness} is not pending: the multisig must schedule ops/readiness.json first`);
  }
  return problems;
}

if (!dryRun) {
  const problems = await checkSetup(timelock);
  if (problems.length) fail("Pre-flight check failed:\n  - " + problems.join("\n  - "));
  const delay = (await call(timelock, "get_min_delay"))[0];
  console.log(
    `Timelock ${timelock} checked: reviewed class, ${BigInt(delay)}s delay, deployed for this multisig, ` +
      "self-administered. Multisig deployed and readiness op pending.",
  );
}

// Order matters: the owner must still hold its seats while it hands them over, and gives up
// each one only after the timelock holds it.
const calls: Call[] = [
  { contractAddress: ADAPTER, entrypoint: "grant_role", calldata: [Roles.DEFAULT_ADMIN, timelock] },
  { contractAddress: ADAPTER, entrypoint: "grant_role", calldata: [Roles.PAUSE_MANAGER, MULTISIG] },
  { contractAddress: ADAPTER, entrypoint: "set_delegate", calldata: [timelock] },
  { contractAddress: ADAPTER, entrypoint: "transfer_ownership", calldata: [timelock] },
  { contractAddress: ADAPTER, entrypoint: "renounce_role", calldata: [Roles.DEFAULT_ADMIN, CURRENT_OWNER] },
  { contractAddress: TOKEN, entrypoint: "register_governance_admin", calldata: [timelock] },
  // StarkGate tokens reject renounce() for governance admin, but allow removing yourself.
  { contractAddress: TOKEN, entrypoint: "remove_governance_admin", calldata: [CURRENT_OWNER] },
];

console.log(`\nMigration multicall, signed by the current owner ${CURRENT_OWNER}:`);
calls.forEach((c, i) =>
  console.log(`  ${i + 1}. ${c.contractAddress === ADAPTER ? "adapter" : "token  "} ${c.entrypoint}(${(c.calldata as string[]).join(", ")})`),
);

if (values.simulate || dryRun) {
  // Validation is skipped (no signature), so this checks execution only, against live state.
  const account = new Account({ provider, address: CURRENT_OWNER, signer: stark.randomAddress() });
  const {
    simulated_transactions: [result],
  } = await account.simulateTransaction([{ type: TransactionType.INVOKE, payload: calls }], {
    skipValidate: true,
    tip: 0,
  });
  const trace = result.transaction_trace as { execute_invocation?: { revert_reason?: string } };
  const revert = trace.execute_invocation?.revert_reason;
  console.log(revert ? `\nSimulation REVERTED:\n${revert}` : `\nSimulation against ${NETWORK}: succeeded.`);
  if (revert) fail("");
}

const out = new URL("../out/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
if (dryRun) {
  const file = { description: "Handover multicall (dry run)", network: NETWORK, signer: "owner", calls };
  fs.writeFileSync(new URL("migration.dry-run.json", out), JSON.stringify(file, null, 2) + "\n");
  console.log("\nWrote scripts/out/migration.dry-run.json (placeholders; not for signing).");
} else {
  const file = { description: "Handover multicall", network: NETWORK, signer: "owner", calls };
  fs.writeFileSync(new URL("migration.json", out), JSON.stringify(file, null, 2) + "\n");
  const toml = calls
    .map((c) => `[[call]]\ncall_type = "invoke"\ncontract_address = "${c.contractAddress}"\nfunction = "${c.entrypoint}"\ninputs = [${(c.calldata as string[]).map((x) => `"${x}"`).join(", ")}]\n`)
    .join("\n");
  fs.writeFileSync(new URL("migration.toml", out), toml);
  console.log("\nWrote scripts/out/migration.json (wallet calls) and scripts/out/migration.toml (sncast multicall run).");
}

if (values.send) {
  const owner = new Account({ provider, address: CURRENT_OWNER, signer: ownerKey! });
  const { transaction_hash } = await owner.execute(calls);
  console.log(`\nMigration sent: ${transaction_hash}`);
  const receipt = await provider.waitForTransaction(transaction_hash);
  console.log(`Status: ${(receipt as { execution_status?: string }).execution_status ?? "accepted"}`);
}
