// Declares (if needed) and deploys SolvTimelockController. The deployer gets no rights: the
// constructor gives the multisig its roles and leaves the timelock administering itself.
// The private key is read from the environment at runtime and never written anywhere.
//
//   NETWORK=mainnet SOLV_MULTISIG=0x... DEPLOYER_ADDRESS=0x... DEPLOYER_PRIVATE_KEY=0x... npm run deploy
//     simulates only; add `-- --send` to broadcast
//   NETWORK=mainnet-rehearsal ... npm run deploy -- --min-delay 600 [--send]   (rehearsals only)
import fs from "node:fs";
import { parseArgs } from "node:util";
import { Account, CallData, TransactionType, hash, num } from "starknet";
import {
  EXPECTED_TIMELOCK_CLASS_HASH,
  MIN_DELAY,
  MULTISIG,
  NETWORK,
  REHEARSAL,
  Roles,
  TIMELOCK_ARTIFACT,
  TIMELOCK_CASM_ARTIFACT,
  TIMELOCK_SALT,
  isPlaceholder,
} from "./config.js";
import { call, callBool, classHashAt, provider } from "./chain.js";
import { expectedTimelockAddress, readableDelay, timelockConstructorCalldata } from "./timelock.js";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({
  options: { send: { type: "boolean" }, "min-delay": { type: "string" } },
});
if (values["min-delay"] && !REHEARSAL) fail("--min-delay is for rehearsals only.");
const minDelay = values["min-delay"] ? Number(values["min-delay"]) : MIN_DELAY;
if (!Number.isSafeInteger(minDelay) || minDelay <= 0) fail(`--min-delay must be a positive number of seconds, got ${values["min-delay"]}.`);
// With the same multisig, a 72h timelock here would be the real one (same address).
if (REHEARSAL && minDelay === MIN_DELAY) {
  fail(`A rehearsal deploys its own timelock: pass --min-delay with a delay other than ${MIN_DELAY}s, e.g. 600.`);
}

if (!process.env.SOLV_MULTISIG || isPlaceholder(MULTISIG)) fail("Set SOLV_MULTISIG to the agreed multisig.");

const sierra = JSON.parse(fs.readFileSync(TIMELOCK_ARTIFACT, "utf8"));
const casm = JSON.parse(fs.readFileSync(TIMELOCK_CASM_ARTIFACT, "utf8"));
const classHash = num.toHex(hash.computeContractClassHash(sierra));
if (BigInt(classHash) !== BigInt(EXPECTED_TIMELOCK_CLASS_HASH)) {
  fail(`Built class hash ${classHash} != reviewed ${EXPECTED_TIMELOCK_CLASS_HASH}. Check toolchain and sources.`);
}

if (!(await classHashAt(MULTISIG))) fail(`No contract deployed at SOLV_MULTISIG ${MULTISIG}.`);

// A fixed salt and a deployer-independent address: the timelock's address is known before
// it is deployed, anyone deploying the same thing gets the same, correctly configured,
// contract, and migration and verify can check the address instead of trusting it.
const constructorCalldata = timelockConstructorCalldata(minDelay, MULTISIG);
const abiCalldata = new CallData(sierra.abi).compile("constructor", {
  min_delay: minDelay,
  proposers: [MULTISIG],
  executors: [MULTISIG],
  admin: 0,
});
if (abiCalldata.length !== constructorCalldata.length || abiCalldata.some((felt, i) => BigInt(felt) !== BigInt(constructorCalldata[i]))) {
  fail("Constructor calldata disagrees with the contract ABI.");
}
const salt = TIMELOCK_SALT;
const expectedAddress = expectedTimelockAddress(minDelay, MULTISIG);

console.log(`Network          ${NETWORK}`);
console.log(`Class hash       ${classHash} (matches reviewed build)`);
console.log(`Min delay        ${minDelay}s (${readableDelay(minDelay)})`);
console.log(`Multisig         ${MULTISIG} (proposer, canceller, executor)`);
console.log(`Timelock address ${expectedAddress}`);
if (REHEARSAL) console.log(`Real 72h address ${expectedTimelockAddress(MIN_DELAY, MULTISIG)} (not this one)`);

const deployer = process.env.DEPLOYER_ADDRESS;
const privateKey = process.env.DEPLOYER_PRIVATE_KEY;
if (!deployer || !privateKey) fail("Set DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY.");

// Reads the deployed configuration back from chain and records it.
async function checkAndRecord(address: string, deployTx?: string): Promise<never> {
  const delay = BigInt((await call(address, "get_min_delay"))[0]);
  const checks = {
    minDelay: delay === BigInt(minDelay),
    proposer: await callBool(address, "has_role", [Roles.PROPOSER, MULTISIG]),
    canceller: await callBool(address, "has_role", [Roles.CANCELLER, MULTISIG]),
    executor: await callBool(address, "has_role", [Roles.EXECUTOR, MULTISIG]),
    selfAdmin: await callBool(address, "has_role", [Roles.DEFAULT_ADMIN, address]),
    deployerHasNoAdmin: !(await callBool(address, "has_role", [Roles.DEFAULT_ADMIN, deployer!])),
  };
  console.log("Checks          ", checks);
  if (Object.values(checks).includes(false)) fail("Deployed timelock does not match the expected configuration.");

  const out = new URL("../out/", import.meta.url);
  fs.mkdirSync(out, { recursive: true });
  const record = { network: NETWORK, timelock: address, classHash, minDelay, multisig: MULTISIG, deployTx };
  fs.writeFileSync(new URL(`deployment-${NETWORK}.json`, out), JSON.stringify(record, null, 2) + "\n");
  console.log(`\nTimelock at ${address}. Saved to scripts/out/deployment-${NETWORK}.json`);
  process.exit(0);
}

const existing = await classHashAt(expectedAddress);
if (existing) {
  if (BigInt(existing) !== BigInt(classHash)) fail(`Address taken by another class (${existing}).`);
  console.log("\nAlready deployed with this configuration.");
  await checkAndRecord(expectedAddress);
}

let declared = true;
try {
  await provider.getClassByHash(classHash);
} catch {
  declared = false;
}

const account = new Account({ provider, address: deployer, signer: privateKey });
const deployPayload = { classHash, salt, unique: false, constructorCalldata };

// Dry run first, signed and validated, against the live chain.
const { simulated_transactions: simulated } = await account.simulateTransaction(
  [
    ...(declared ? [] : [{ type: TransactionType.DECLARE, payload: { contract: sierra, casm } }]),
    { type: TransactionType.DEPLOY, payload: deployPayload },
  ],
  { skipValidate: false },
);
let totalFee = 0n;
for (const [i, sim] of simulated.entries()) {
  const trace = sim.transaction_trace as { execute_invocation?: { revert_reason?: string } };
  if (trace.execute_invocation?.revert_reason) fail(`Simulation reverted:\n${trace.execute_invocation.revert_reason}`);
  totalFee += BigInt(sim.overall_fee);
  console.log(`Simulated        ${!declared && i === 0 ? "declare" : "deploy "} ok, fee ~${Number(sim.overall_fee) / 1e18} STRK`);
}

if (!values.send) {
  console.log(`\nSimulation only (~${Number(totalFee) / 1e18} STRK). Re-run with --send to broadcast.`);
  process.exit(0);
}

if (!declared) {
  const { transaction_hash } = await account.declare({ contract: sierra, casm });
  console.log(`Declare tx       ${transaction_hash}`);
  await provider.waitForTransaction(transaction_hash);
}
const { transaction_hash } = await account.deployContract(deployPayload);
console.log(`Deploy tx        ${transaction_hash}`);
await provider.waitForTransaction(transaction_hash);
const deployed = await classHashAt(expectedAddress);
if (!deployed || BigInt(deployed) !== BigInt(classHash)) fail(`Nothing deployed at ${expectedAddress}.`);
await checkAndRecord(expectedAddress, transaction_hash);
