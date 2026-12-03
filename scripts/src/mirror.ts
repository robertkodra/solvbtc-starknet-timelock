// Builds the mock copy of Solv's mainnet setup that a rehearsal runs against: the same LayerZero
// adapter and StarkGate token classes as Solv's, LayerZero's endpoint on this chain (the real one
// on mainnet), mainnet's rate limits and no peers, so it can't bridge anything. As on mainnet,
// one account, MIRROR_OWNER, ends up in every seat.
//
// Everything happens in one transaction from MIRROR_DEPLOYER (default: MIRROR_OWNER): deploy both
// contracts through the Universal Deployer, set the rate limits, and, if the deployer isn't the
// owner, hand every seat to the owner. The script writes it to scripts/out/mirror.json for the
// deployer to sign on the page, and simulates it against the live chain first.
//
//   NETWORK=mainnet-rehearsal MIRROR_RUN=1 MIRROR_OWNER=0x... [MIRROR_DEPLOYER=0x...] npm run mirror
//   npm run mirror -- --dry-run   (placeholder accounts, no checks; writes the .dry-run.json
//                                  replayed by tests/test_mirror_rehearsal.cairo)
//   NETWORK=sepolia ... DEPLOYER_PRIVATE_KEY=0x... npm run mirror -- --send   (Sepolia only)
//
// A rehearsal hands its mock to a timelock for good, so each one needs a new MIRROR_RUN. Export the
// MIRROR_* line it prints for the other scripts and the page.
//
// The token's minter is the deployer, not the adapter: each address depends on the other's, so
// they can't both be fixed at construction. Minting isn't part of the admin rehearsal.
import "./building-mirror.js"; // first: tells config.ts this run creates the MIRROR_* addresses
import fs from "node:fs";
import { parseArgs } from "node:util";
import {
  Account,
  CairoCustomEnum,
  CallData,
  TransactionType,
  cairo,
  defaultDeployer,
  num,
  shortString,
  stark,
  type Call,
} from "starknet";
import { LZ_ENDPOINT, NETWORK, REHEARSAL, Roles, SOLV_MAINNET, refuseSolvAddress } from "./config.js";
import { call, classHashAt, provider, sameAddress } from "./chain.js";

/** Solv's adapter and token classes on mainnet, declared on both chains. */
const ADAPTER_CLASS = "0x07c02e3797d2c7b848fa94820ffb335617820d2c44d82d6b8cf71c71fbe7dd6e";
const TOKEN_CLASS = "0x05ffbcfeb50d200a0677c48a129a11245a3fc519d1d98d76882d1c9a1b19c6ed";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETHEREUM_EID = 30101;
/** Mainnet today: outbound to Ethereum 5 SolvBTC per 24h, inbound limits off. */
const OUTBOUND_LIMIT = 5n * 10n ** 18n;
const WINDOW = 86400;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({ options: { send: { type: "boolean" }, "dry-run": { type: "boolean" } } });
const dryRun = values["dry-run"] ?? false;
if (!REHEARSAL) fail("The mock is for NETWORK=mainnet-rehearsal or sepolia; NETWORK=mainnet is Solv's real contracts.");
if (values.send && NETWORK !== "sepolia") {
  fail("On mainnet the deployer signs scripts/out/mirror.json on the page with their wallet. --send is for Sepolia only.");
}
if (values.send && dryRun) fail("--send and --dry-run don't mix.");

const placeholder = (text: string) => shortString.encodeShortString(text);
const run = dryRun ? "1" : process.env.MIRROR_RUN;
if (!run || !/^[1-9]\d{0,8}$/.test(run)) fail("Set MIRROR_RUN to a number this rehearsal hasn't used (1, 2, ...).");
const ownerEnv = dryRun ? placeholder("MIRROR_OWNER") : process.env.MIRROR_OWNER;
if (!ownerEnv) fail("Set MIRROR_OWNER to the account that will hold every seat of the mock.");
const owner = num.toHex(ownerEnv);
const deployer = num.toHex(dryRun ? placeholder("MIRROR_DEPLOYER") : (process.env.MIRROR_DEPLOYER ?? owner));
refuseSolvAddress("MIRROR_OWNER", owner);
refuseSolvAddress("MIRROR_DEPLOYER", deployer);
const handOff = !sameAddress(owner, deployer);

// Ownership moves with no accept step: hand the seats only to an account that exists.
if (!dryRun) {
  if (!(await classHashAt(owner))) fail(`MIRROR_OWNER ${owner} is not a deployed account on ${NETWORK}. Activate it first.`);
  if (!(await classHashAt(deployer))) fail(`MIRROR_DEPLOYER ${deployer} is not a deployed account on ${NETWORK}. Activate it first.`);
}

async function abiOfClass(classHash: string) {
  const cls = await provider.getClassByHash(classHash);
  return typeof cls.abi === "string" ? JSON.parse(cls.abi) : cls.abi;
}

// Salts name the chain mode and the run; the deployer is in both constructors. So no two runs,
// deployers or chains share an address, and re-running the same run finds its own mock.
const saltTag = NETWORK === "sepolia" ? "SEP" : "MNR";
const tokenSalt = placeholder(`SOLV_MOCK_TOKEN_${saltTag}_${run}`);
const adapterSalt = placeholder(`SOLV_MOCK_ADAPTER_${saltTag}_${run}`);

const tokenCalldata = new CallData(await abiOfClass(TOKEN_CLASS)).compile("constructor", {
  name: placeholder("Timelock Rehearsal Mock"),
  symbol: placeholder("tlMOCK"),
  decimals: 18,
  initial_supply: cairo.uint256(0),
  recipient: deployer,
  permitted_minter: deployer,
  provisional_governance_admin: deployer,
  upgrade_delay: 0, // as mainnet
});
const {
  calls: [deployToken],
  addresses: [tokenAddress],
} = defaultDeployer.buildDeployerCall(
  { classHash: TOKEN_CLASS, salt: tokenSalt, unique: false, constructorCalldata: tokenCalldata },
  deployer,
);
const token = num.toHex(tokenAddress);

const adapterCalldata = new CallData(await abiOfClass(ADAPTER_CLASS)).compile("constructor", {
  erc20_token: token,
  minter_burner: token,
  lz_endpoint: LZ_ENDPOINT,
  owner: deployer,
  native_token: STRK,
  shared_decimals: 8, // as mainnet
});
const {
  calls: [deployAdapter],
  addresses: [adapterAddress],
} = defaultDeployer.buildDeployerCall(
  { classHash: ADAPTER_CLASS, salt: adapterSalt, unique: false, constructorCalldata: adapterCalldata },
  deployer,
);
const adapter = num.toHex(adapterAddress);
refuseSolvAddress("the mock adapter", adapter);
refuseSolvAddress("the mock token", token);

const calls: Call[] = [
  deployToken,
  deployAdapter,
  {
    contractAddress: adapter,
    entrypoint: "set_rate_limits",
    calldata: CallData.compile({
      rate_limits: [{ dst_eid: ETHEREUM_EID, limit: OUTBOUND_LIMIT, window: WINDOW }],
      direction: new CairoCustomEnum({ Outbound: {} }),
    }),
  },
  {
    contractAddress: adapter,
    entrypoint: "set_rate_limits_enabled",
    calldata: CallData.compile({ enabled: { is_outbound_enabled: true, is_inbound_enabled: false } }),
  },
  // Every seat the deployer holds, in the order the real handover uses: give each one only
  // after the owner holds it.
  ...(handOff
    ? [
        { contractAddress: adapter, entrypoint: "grant_role", calldata: [Roles.DEFAULT_ADMIN, owner] },
        { contractAddress: adapter, entrypoint: "set_delegate", calldata: [owner] },
        { contractAddress: adapter, entrypoint: "transfer_ownership", calldata: [owner] },
        { contractAddress: adapter, entrypoint: "renounce_role", calldata: [Roles.DEFAULT_ADMIN, deployer] },
        { contractAddress: token, entrypoint: "register_governance_admin", calldata: [owner] },
        { contractAddress: token, entrypoint: "remove_governance_admin", calldata: [deployer] },
      ]
    : []),
].map((c) => ({ ...c, calldata: (c.calldata as string[]).map((felt) => num.toHex(felt)) }));

const exports = `export NETWORK=${NETWORK} MIRROR_ADAPTER=${adapter} MIRROR_TOKEN=${token} MIRROR_OWNER=${owner}`;

console.log(`Mock for ${NETWORK}, run ${run}:`);
console.log(`  adapter   ${adapter}  (class ${ADAPTER_CLASS}, as Solv's)`);
console.log(`  token     ${token}  (class ${TOKEN_CLASS}, as Solv's)`);
console.log(`  endpoint  ${LZ_ENDPOINT}${NETWORK === "mainnet-rehearsal" ? " (LayerZero's real mainnet endpoint)" : ""}`);
console.log(`  limits    outbound to eid ${ETHEREUM_EID} ${OUTBOUND_LIMIT} per ${WINDOW}s, inbound off; no peers`);
console.log(`  seats     ${handOff ? `deployer ${deployer}, then handed to ${owner}` : `owner ${owner}, who also deploys it`}`);

// On a mainnet rehearsal, check the mock copies today's real limits.
if (NETWORK === "mainnet-rehearsal") {
  // RateLimit { amount_in_flight, last_updated, limit, window }
  const [, , limit, window] = (await call(SOLV_MAINNET.adapter, "get_outbound_rate_limit", [ETHEREUM_EID])).map(BigInt);
  const [outboundOn, inboundOn] = (await call(SOLV_MAINNET.adapter, "get_rate_limit_enabled")).map(BigInt);
  const same = limit === OUTBOUND_LIMIT && window === BigInt(WINDOW) && outboundOn === 1n && inboundOn === 0n;
  console.log(
    `  real      Solv's adapter today: outbound ${limit} per ${window}s, inbound ${inboundOn ? "on" : "off"}` +
      (same ? " (the same)" : " (DIFFERENT: tell us)"),
  );
}

const out = new URL("../out/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
const description = `Deploy the ${NETWORK} mock (run ${run})${handOff ? " and hand its seats to the owner" : ""}`;
const file = { description, network: NETWORK, signer: deployer, calls };

if (dryRun) {
  fs.writeFileSync(new URL("mirror.dry-run.json", out), JSON.stringify(file, null, 2) + "\n");
  console.log("\nWrote scripts/out/mirror.dry-run.json (placeholders; not for signing).");
  process.exit(0);
}

const existing = await classHashAt(adapter);
if (existing || (await classHashAt(token))) {
  // Already built: report its seats instead of writing anything to sign.
  if (!existing) fail(`Something is deployed at the token address ${token} but not at the adapter: use a new MIRROR_RUN.`);
  const seatOwner = (await call(adapter, "owner"))[0];
  console.log(`\nAlready deployed. Adapter owner now ${num.toHex(seatOwner)}. Nothing written.`);
  console.log(`\n${exports}`);
  process.exit(0);
}

// Validation is skipped (no signature), so this checks execution only, against live state:
// the deploys, the adapter constructor's call to the endpoint, the limits and the hand-off.
const simulator = new Account({ provider, address: deployer, signer: stark.randomAddress() });
const {
  simulated_transactions: [result],
} = await simulator.simulateTransaction([{ type: TransactionType.INVOKE, payload: calls }], {
  skipValidate: true,
  tip: 0,
});
const trace = result.transaction_trace as { execute_invocation?: { revert_reason?: string } };
const revert = trace.execute_invocation?.revert_reason;
if (revert) fail(`\nSimulation REVERTED:\n${revert}`);
console.log(`\nSimulation against ${NETWORK}: succeeded (${calls.length} calls, fee ~${Number(result.overall_fee) / 1e18} STRK).`);

fs.writeFileSync(new URL("mirror.json", out), JSON.stringify(file, null, 2) + "\n");
console.log(`Wrote scripts/out/mirror.json: ${calls.length} calls, signed by ${deployer}.`);

if (values.send) {
  const privateKey = process.env.DEPLOYER_PRIVATE_KEY;
  if (!privateKey) fail("--send signs as MIRROR_DEPLOYER: set DEPLOYER_PRIVATE_KEY to its key.");
  const account = new Account({ provider, address: deployer, signer: privateKey });
  const { transaction_hash } = await account.execute(calls);
  console.log(`Mock tx     ${transaction_hash}`);
  await provider.waitForTransaction(transaction_hash);
  console.log(`Adapter owner now ${num.toHex((await call(adapter, "owner"))[0])}.`);
} else {
  console.log("The deployer signs it on the page (npm run sign) with their wallet.");
}
console.log(`\nIn every terminal: ${exports}`);
console.log("Then, once the transaction has succeeded: npm run verify -- --expect before");
