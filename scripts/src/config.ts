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

// Solv's SolvBTC deployment. Today's owner is an Argent account with no guardian; it is also the
// admin, the LayerZero delegate and the token governance admin. Mainnet addresses can't be overridden.
const MAINNET: Deployment = {
  adapter: "0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9",
  token: "0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68",
  endpoint: "0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68",
  currentOwner: "0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c",
};
const LZ_SEPOLIA_ENDPOINT = "0x0316d70a6e0445a58c486215fac8ead48d3db985acde27efca9130da4c675878";

// Sepolia: a rehearsal mirror built by src/sepolia-mirror.ts, selected by the MIRROR_* line it
// prints. There is no default: a rehearsal hands its mirror to a timelock for good, so a stale
// one must not be picked up silently. sepolia-mirror creates them, so it runs without: it says so
// by importing building-mirror.ts first, and gets empty addresses it doesn't use.
function sepoliaMirror(): Deployment {
  const env = {
    MIRROR_ADAPTER: process.env.MIRROR_ADAPTER,
    MIRROR_TOKEN: process.env.MIRROR_TOKEN,
    MIRROR_OWNER: process.env.MIRROR_OWNER,
  };
  const missing = Object.keys(env).filter((name) => !env[name as keyof typeof env]);
  const buildingMirror = (globalThis as Record<symbol, unknown>)[Symbol.for("solv.buildingMirror")] === true;
  if (missing.length && !buildingMirror) {
    console.error(
      `NETWORK=sepolia needs the mirror's addresses; missing ${missing.join(", ")}. ` +
        "Export the line npm run sepolia-mirror printed for this rehearsal.",
    );
    process.exit(1);
  }
  return {
    adapter: env.MIRROR_ADAPTER ?? "",
    token: env.MIRROR_TOKEN ?? "",
    endpoint: LZ_SEPOLIA_ENDPOINT,
    currentOwner: env.MIRROR_OWNER ?? "",
  };
}

export const {
  adapter: ADAPTER,
  token: TOKEN,
  endpoint: ENDPOINT,
  currentOwner: CURRENT_OWNER,
} = NETWORK === "mainnet" ? MAINNET : sepoliaMirror();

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
