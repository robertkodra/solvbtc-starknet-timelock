// Builds a Sepolia copy of Solv's mainnet setup for rehearsals: the same LayerZero adapter and
// StarkGate token classes, LayerZero's Sepolia endpoint, and today's mainnet rate limits. The
// deployer plays Solv's current owner. Safe to re-run: existing pieces are skipped.
//
//   NETWORK=sepolia DEPLOYER_ADDRESS=0x... DEPLOYER_PRIVATE_KEY=0x... npm run sepolia-mirror
//
// The token's minter is the deployer, not the adapter: each address depends on the other's,
// so they can't both be fixed at construction. Minting isn't part of the admin rehearsal.
import { Account, CairoCustomEnum, CallData, cairo, hash, num, shortString } from "starknet";
import { NETWORK } from "./config.js";
import { call, classHashAt, provider } from "./chain.js";

const ADAPTER_CLASS = "0x07c02e3797d2c7b848fa94820ffb335617820d2c44d82d6b8cf71c71fbe7dd6e"; // as mainnet
const TOKEN_CLASS = "0x05ffbcfeb50d200a0677c48a129a11245a3fc519d1d98d76882d1c9a1b19c6ed"; // as mainnet
const LZ_SEPOLIA_ENDPOINT = "0x0316d70a6e0445a58c486215fac8ead48d3db985acde27efca9130da4c675878";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const ETHEREUM_EID = 30101;
const FIVE_BTC = 5n * 10n ** 18n;
/** Each rehearsal hands the mirror to a timelock for good, so every run gets a fresh mirror. */
const MIRROR_RUN = 2;

if (NETWORK !== "sepolia") throw new Error("The mirror is for NETWORK=sepolia only.");
const deployer = process.env.DEPLOYER_ADDRESS;
const privateKey = process.env.DEPLOYER_PRIVATE_KEY;
if (!deployer || !privateKey) throw new Error("Set DEPLOYER_ADDRESS and DEPLOYER_PRIVATE_KEY.");
const account = new Account({ provider, address: deployer, signer: privateKey });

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
const tokenSalt = shortString.encodeShortString(`SOLV_MIRROR_TOKEN_${MIRROR_RUN}`);
const token = hash.calculateContractAddressFromHash(tokenSalt, TOKEN_CLASS, tokenCalldata, 0);

const adapterCalldata = new CallData(await abiOfClass(ADAPTER_CLASS)).compile("constructor", {
  erc20_token: token,
  minter_burner: token,
  lz_endpoint: LZ_SEPOLIA_ENDPOINT,
  owner: deployer,
  native_token: STRK,
  shared_decimals: 8, // as mainnet
});
const adapterSalt = shortString.encodeShortString(`SOLV_MIRROR_ADAPTER_${MIRROR_RUN}`);
const adapter = hash.calculateContractAddressFromHash(adapterSalt, ADAPTER_CLASS, adapterCalldata, 0);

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
const owner = (await call(adapter, "owner"))[0];
if (BigInt(limitLow) + (BigInt(limitHigh ?? 0) << 128n) !== FIVE_BTC && BigInt(owner) === BigInt(deployer)) {
  const { transaction_hash } = await account.execute([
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
  console.log(`Limits tx   ${transaction_hash}`);
  await provider.waitForTransaction(transaction_hash);
}

console.log(`\nSepolia mirror (owner ${num.toHex(owner)}):`);
console.log(`  adapter   ${adapter}`);
console.log(`  token     ${token}`);
console.log(`  endpoint  ${LZ_SEPOLIA_ENDPOINT}`);
