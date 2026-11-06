// Solv's SolvBTC LayerZero deployment (mainnet, plus a Sepolia mirror) and the timelock setup around it.
import { selector, shortString } from "starknet";

const DEFAULT_RPC = {
  mainnet: "https://mainnet.nodes.starknet.org/rpc/v0_10",
  sepolia: "https://sepolia.nodes.starknet.org/rpc/v0_10",
} as const;
export const NETWORK = (process.env.NETWORK ?? "mainnet") as keyof typeof DEFAULT_RPC;
if (!Object.hasOwn(DEFAULT_RPC, NETWORK)) throw new Error(`NETWORK must be mainnet or sepolia, got ${NETWORK}`);
export const RPC_URL = process.env.STARKNET_RPC_URL ?? DEFAULT_RPC[NETWORK];
/** The RPC must serve the chain NETWORK names; src/chain.ts checks it on load. */
export const CHAIN_ID = { mainnet: "0x534e5f4d41494e", sepolia: "0x534e5f5345504f4c4941" }[NETWORK];

type Deployment = { adapter: string; token: string; endpoint: string; currentOwner: string };
const DEPLOYMENTS: Record<typeof NETWORK, Deployment> = {
  // Solv's SolvBTC deployment. Today's owner is an Argent account with no guardian; it is also
  // the admin, the LayerZero delegate and the token governance admin.
  mainnet: {
    adapter: "0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9",
    token: "0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68",
    endpoint: "0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68",
    currentOwner: "0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c",
  },
  // Rehearsal mirror (run 2) built by src/sepolia-mirror.ts: same adapter and token classes as mainnet,
  // LayerZero's Sepolia endpoint, and the rehearsal deployer in the owner's seats. Run 2 has
  // already been handed to its timelock; later runs are selected with the MIRROR_* variables below.
  sepolia: {
    adapter: "0x07d93629aaf18068028f0e2cad763508038f88d66a224e9cf336e8fc63dae501",
    token: "0x0238cb736e1865d64031c91da4bc6c6c2ee74bf88a9b5696e9cfccfac6eeafe4",
    endpoint: "0x0316d70a6e0445a58c486215fac8ead48d3db985acde27efca9130da4c675878",
    currentOwner: "0x02ef3ad7ee6bbb831baf3d063dcc5b3a9850d8a0a16e6a05b8fdf8051a535387",
  },
};

// Sepolia only: MIRROR_ADAPTER, MIRROR_TOKEN and MIRROR_OWNER, printed by sepolia-mirror, point
// every script at a fresh mirror. Mainnet addresses can't be overridden.
const mirror: Partial<Deployment> =
  NETWORK === "sepolia"
    ? Object.fromEntries(
        Object.entries({
          adapter: process.env.MIRROR_ADAPTER,
          token: process.env.MIRROR_TOKEN,
          currentOwner: process.env.MIRROR_OWNER,
        }).filter(([, value]) => value),
      )
    : {};
export const {
  adapter: ADAPTER,
  token: TOKEN,
  endpoint: ENDPOINT,
  currentOwner: CURRENT_OWNER,
} = { ...DEPLOYMENTS[NETWORK], ...mirror };

/** 72 hours, the same as Solv's Ethereum TimelockController. */
export const MIN_DELAY = 72 * 60 * 60;

/** Stand-in until Solv and LayerZero agree on a multisig. Scripts refuse it on mainnet. */
export const MULTISIG_PLACEHOLDER = shortString.encodeShortString("SOLV_MULTISIG_PLACEHOLDER");
export const MULTISIG = process.env.SOLV_MULTISIG ?? MULTISIG_PLACEHOLDER;
export const TIMELOCK = process.env.SOLV_TIMELOCK;

/** Class hash of the reviewed build (Scarb 2.21.0, OpenZeppelin 4.0.1; dev and release agree). */
export const EXPECTED_TIMELOCK_CLASS_HASH =
  "0x072cadf4388cde1302e61cee493ec0a46986d5847d995fbfbc5261ba405a6939";
/** Fixed UDC salt, so the timelock's address follows from its class and constructor arguments. */
export const TIMELOCK_SALT = shortString.encodeShortString("SOLV_TIMELOCK");
/** Salt of ops/readiness.json, the operation the multisig schedules before the handover. */
export const READINESS_SALT = shortString.encodeShortString("SOLV_READINESS");

/** Built by `scarb build`. */
export const TIMELOCK_ARTIFACT = new URL(
  "../../target/dev/solv_timelock_SolvTimelockController.contract_class.json",
  import.meta.url,
);
export const TIMELOCK_CASM_ARTIFACT = new URL(
  "../../target/dev/solv_timelock_SolvTimelockController.compiled_contract_class.json",
  import.meta.url,
);

export const Roles = {
  DEFAULT_ADMIN: "0x0",
  // OFTMintBurnAdapter (short strings)
  PAUSE_MANAGER: shortString.encodeShortString("PAUSE_MANAGER_ROLE"),
  RATE_LIMITER_MANAGER: shortString.encodeShortString("RATE_LIMITER_MANAGER_ROLE"),
  FEE_MANAGER: shortString.encodeShortString("FEE_MANAGER_ROLE"),
  UPGRADE_MANAGER: shortString.encodeShortString("UPGRADE_MANAGER_ROLE"),
  // OpenZeppelin TimelockController (selector!)
  PROPOSER: selector.getSelectorFromName("PROPOSER_ROLE"),
  CANCELLER: selector.getSelectorFromName("CANCELLER_ROLE"),
  EXECUTOR: selector.getSelectorFromName("EXECUTOR_ROLE"),
} as const;

/** Names usable instead of an address in op specs. */
export function resolveTarget(name: string): string {
  const known: Record<string, string | undefined> = {
    adapter: ADAPTER,
    token: TOKEN,
    endpoint: ENDPOINT,
    timelock: TIMELOCK,
  };
  if (name in known) {
    const address = known[name];
    if (!address) throw new Error(`"${name}" needs SOLV_TIMELOCK to be set`);
    return address;
  }
  return name;
}

export function isPlaceholder(address: string): boolean {
  return BigInt(address) === BigInt(MULTISIG_PLACEHOLDER);
}
