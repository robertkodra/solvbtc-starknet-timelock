// Builds a Sepolia copy of Solv's mainnet setup for rehearsals: the same LayerZero adapter and
// StarkGate token classes, LayerZero's Sepolia endpoint, and today's mainnet rate limits. As on
// mainnet, one account ends up in every seat: the deployer, or MIRROR_OWNER if set, so a
// rehearsal partner can sign the handover from their own wallet. Prints the plan unless --send;
// safe to re-run, done steps are skipped.
//
//   NETWORK=sepolia MIRROR_RUN=3 [MIRROR_OWNER=0x...] DEPLOYER_ADDRESS=0x... DEPLOYER_PRIVATE_KEY=0x... \
//     npm run sepolia-mirror -- --send
//
// A rehearsal hands its mirror to a timelock for good, so each rehearsal needs a new MIRROR_RUN
// (runs 1 and 2 are spent). Export the MIRROR_* line it prints for the other scripts.
//
// The token's minter is the deployer, not the adapter: each address depends on the other's,
// so they can't both be fixed at construction. Minting isn't part of the admin rehearsal.
import "./building-mirror.js"; // first: tells config.ts this run creates the MIRROR_* addresses
import { parseArgs } from "node:util";
import { Account, CairoCustomEnum, CallData, cairo, hash, num, shortString, type Call } from "starknet";
import { NETWORK, Roles } from "./config.js";
import { call, classHashAt, provider, sameAddress } from "./chain.js";

const ADAPTER_CLASS = "0x07c02e3797d2c7b848fa94820ffb335617820d2c44d82d6b8cf71c71fbe7dd6e"; // as mainnet
const TOKEN_CLASS = "0x05ffbcfeb50d200a0677c48a129a11245a3fc519d1d98d76882d1c9a1b19c6ed"; // as mainnet
const LZ_SEPOLIA_ENDPOINT = "0x0316d70a6e0445a58c486215fac8ead48d3db985acde27efca9130da4c675878";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETHEREUM_EID = 30101;
const FIVE_BTC = 5n * 10n ** 18n;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values } = parseArgs({ options: { send: { type: "boolean" } } });
if (NETWORK !== "sepolia") fail("The mirror is for NETWORK=sepolia only.");
const run = process.env.MIRROR_RUN;
if (!run || !/^[1-9]\d*$/.test(run)) fail("Set MIRROR_RUN to a new number for a fresh mirror (runs 1 and 2 are spent).");
const deployer = process.env.DEPLOYER_ADDRESS;
const privateKey = process.env.DEPLOYER_PRIVATE_KEY;
if (!deployer || !privateKey) fail("Set DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY.");
const account = new Account({ provider, address: deployer, signer: privateKey });

// Ownership moves with no accept step: hand the seats only to an account that exists.
const finalOwner = num.toHex(process.env.MIRROR_OWNER ?? deployer);
const handOff = !sameAddress(finalOwner, deployer);
if (handOff && !(await classHashAt(finalOwner))) fail(`MIRROR_OWNER ${finalOwner} is not a deployed account on Sepolia.`);

async function abiOfClass(classHash: string) {
  const cls = await provider.getClassByHash(classHash);
  return typeof cls.abi === "string" ? JSON.parse(cls.abi) : cls.abi;
}

const tokenCalldata = new CallData(await abiOfClass(TOKEN_CLASS)).compile("constructor", {
  name: shortString.encodeShortString("Solv BTC Mirror"),
  symbol: shortString.encodeShortString("tSolvBTC"),
  decimals: 18,
  initial_supply: cairo.uint256(0),
  recipient: deployer,
  permitted_minter: deployer,
  provisional_governance_admin: deployer,
  upgrade_delay: 0, // as mainnet
});
const tokenSalt = shortString.encodeShortString(`SOLV_MIRROR_TOKEN_${run}`);
const token = num.toHex(hash.calculateContractAddressFromHash(tokenSalt, TOKEN_CLASS, tokenCalldata, 0));

const adapterCalldata = new CallData(await abiOfClass(ADAPTER_CLASS)).compile("constructor", {
  erc20_token: token,
  minter_burner: token,
  lz_endpoint: LZ_SEPOLIA_ENDPOINT,
  owner: deployer,
  native_token: STRK,
  shared_decimals: 8, // as mainnet
});
const adapterSalt = shortString.encodeShortString(`SOLV_MIRROR_ADAPTER_${run}`);
const adapter = num.toHex(hash.calculateContractAddressFromHash(adapterSalt, ADAPTER_CLASS, adapterCalldata, 0));

const exports = `export NETWORK=sepolia MIRROR_ADAPTER=${adapter} MIRROR_TOKEN=${token} MIRROR_OWNER=${finalOwner}`;

if (!values.send) {
  const deployed = Boolean(await classHashAt(adapter));
  console.log(`Sepolia mirror, run ${run}${deployed ? " (already deployed)" : ""}:`);
  console.log(`  adapter   ${adapter}`);
  console.log(`  token     ${token}`);
  console.log(`  endpoint  ${LZ_SEPOLIA_ENDPOINT}`);
  console.log(`  seats     ${handOff ? `deployer ${deployer}, then handed to ${finalOwner}` : `deployer ${deployer}`}`);
  console.log(`\nPlan only. Re-run with --send to deploy, set mainnet's rate limits${handOff ? " and hand over the seats" : ""}.`);
  console.log(`Then: ${exports}`);
  process.exit(0);
}

async function send(label: string, calls: Call[]) {
  const { transaction_hash } = await account.execute(calls);
  console.log(`${label.padEnd(11)} ${transaction_hash}`);
  await provider.waitForTransaction(transaction_hash);
}

const toDeploy = [];
if (!(await classHashAt(token))) {
  toDeploy.push({ classHash: TOKEN_CLASS, salt: tokenSalt, unique: false, constructorCalldata: tokenCalldata });
}
if (!(await classHashAt(adapter))) {
  toDeploy.push({ classHash: ADAPTER_CLASS, salt: adapterSalt, unique: false, constructorCalldata: adapterCalldata });
}
if (toDeploy.length) {
  const { transaction_hash } = await account.deployContract(toDeploy);
  console.log(`Deploy tx   ${transaction_hash}`);
  await provider.waitForTransaction(transaction_hash);
}

// Mainnet today: outbound to Ethereum 5 SolvBTC per 24h, inbound disabled.
const [, , limitLow, limitHigh] = await call(adapter, "get_outbound_rate_limit", [ETHEREUM_EID]);
let owner = (await call(adapter, "owner"))[0];
if (BigInt(limitLow) + (BigInt(limitHigh ?? 0) << 128n) !== FIVE_BTC && sameAddress(owner, deployer)) {
  await send("Limits tx", [
    {
      contractAddress: adapter,
      entrypoint: "set_rate_limits",
      calldata: CallData.compile({
        rate_limits: [{ dst_eid: ETHEREUM_EID, limit: FIVE_BTC, window: 86400 }],
        direction: new CairoCustomEnum({ Outbound: {} }),
      }),
    },
    {
      contractAddress: adapter,
      entrypoint: "set_rate_limits_enabled",
      calldata: CallData.compile({ enabled: { is_outbound_enabled: true, is_inbound_enabled: false } }),
    },
  ]);
}

// Every seat the deployer holds, in the order the real handover uses: take each one before
// giving it up.
if (handOff && sameAddress(owner, deployer)) {
  await send("Seats tx", [
    { contractAddress: adapter, entrypoint: "grant_role", calldata: [Roles.DEFAULT_ADMIN, finalOwner] },
    { contractAddress: adapter, entrypoint: "set_delegate", calldata: [finalOwner] },
    { contractAddress: adapter, entrypoint: "transfer_ownership", calldata: [finalOwner] },
    { contractAddress: adapter, entrypoint: "renounce_role", calldata: [Roles.DEFAULT_ADMIN, deployer] },
    { contractAddress: token, entrypoint: "register_governance_admin", calldata: [finalOwner] },
    { contractAddress: token, entrypoint: "remove_governance_admin", calldata: [deployer] },
  ]);
  owner = (await call(adapter, "owner"))[0];
}

console.log(`\nSepolia mirror, run ${run} (owner ${num.toHex(owner)}):`);
console.log(`  adapter   ${adapter}`);
console.log(`  token     ${token}`);
console.log(`  endpoint  ${LZ_SEPOLIA_ENDPOINT}`);
console.log(`\n${exports}`);
console.log("Then check the seats: npm run verify -- --expect before");
