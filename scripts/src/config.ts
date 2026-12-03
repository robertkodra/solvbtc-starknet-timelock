// Solv's SolvBTC LayerZero deployment on mainnet, the mock copies rehearsals run against, and
// the timelock setup around them.
import { selector, shortString } from "starknet";

/**
 * NETWORK picks one of three modes, and nothing else does:
 * - `mainnet`: Solv's real adapter, token and owner, fixed below. 72h only.
 * - `mainnet-rehearsal`: Starknet mainnet, but against a mock adapter and token built by
 *   src/mirror.ts and named by MIRROR_*. Short delays allowed. Never Solv's contracts.
 * - `sepolia`: the same mock on Sepolia, for development.
 */
const MODES = {
  mainnet: { chain: "mainnet", rehearsal: false },
  "mainnet-rehearsal": { chain: "mainnet", rehearsal: true },
  sepolia: { chain: "sepolia", rehearsal: true },
} as const;
export type Network = keyof typeof MODES;
export const NETWORK = (process.env.NETWORK ?? "mainnet") as Network;
if (!Object.hasOwn(MODES, NETWORK)) {
  throw new Error(`NETWORK must be mainnet, mainnet-rehearsal or sepolia, got ${NETWORK}`);
}
/** The chain the mode runs on. */
export const CHAIN = MODES[NETWORK].chain;
/** True for mainnet-rehearsal and sepolia: mock contracts, short delays allowed. */
export const REHEARSAL = MODES[NETWORK].rehearsal;
const DEFAULT_RPC = {
  mainnet: "https://mainnet.nodes.starknet.org/rpc/v0_10",
  sepolia: "https://sepolia.nodes.starknet.org/rpc/v0_10",
} as const;
export const RPC_URL = process.env.STARKNET_RPC_URL ?? DEFAULT_RPC[CHAIN];
/** The RPC must serve this chain; src/chain.ts checks it on load. */
export const CHAIN_ID = { mainnet: "0x534e5f4d41494e", sepolia: "0x534e5f5345504f4c4941" }[CHAIN];

type Deployment = { adapter: string; token: string; endpoint: string; currentOwner: string };

// Solv's SolvBTC deployment. Today's owner is an Argent account with no guardian; it is also the
// admin, the LayerZero delegate and the token governance admin. These can't be overridden.
export const SOLV_MAINNET: Deployment = {
  adapter: "0x07a80371335839639f32a8faddf52f4cfc35bd06f77cf0c4d054dd349f5ccee9",
  token: "0x0593e034dda23eea82d2ba9a30960ed42cf4a01502cc2351dc9b9881f9931a68",
  endpoint: "0x0524e065abff21d225fb7b28f26ec2f48314ace6094bc085f0a7cf1dc2660f68",
  currentOwner: "0x0371d2d9fa835079a8c0b2179b7cdd575e67f6255655b0911856372e347847c",
};
/** LayerZero's endpoint on each chain. A mainnet rehearsal's mock uses the real one. */
export const LZ_ENDPOINT = {
  mainnet: SOLV_MAINNET.endpoint,
  sepolia: "0x0316d70a6e0445a58c486215fac8ead48d3db985acde27efca9130da4c675878",
}[CHAIN];

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Stops if `address` is one of Solv's real mainnet contracts or its owner. */
export function refuseSolvAddress(name: string, address: string | undefined) {
  if (!address) return;
  for (const [role, real] of Object.entries(SOLV_MAINNET)) {
    if (BigInt(address) === BigInt(real)) {
      fail(`${name} is Solv's real mainnet ${role === "currentOwner" ? "owner" : role} (${real}). A rehearsal must use the mock's addresses.`);
    }
  }
}

const MIRROR_VARS = ["MIRROR_ADAPTER", "MIRROR_TOKEN", "MIRROR_OWNER"] as const;

// A rehearsal runs against the mock named by the MIRROR_* line src/mirror.ts prints. There is no
// default: a rehearsal hands its mock to a timelock for good, so a stale one must not be picked up
// silently. mirror.ts creates them, so it runs without: it says so by importing
// building-mirror.ts first, and gets empty addresses it doesn't use.
function mirror(): Deployment {
  const env = Object.fromEntries(MIRROR_VARS.map((name) => [name, process.env[name]]));
  const missing = MIRROR_VARS.filter((name) => !env[name]);
  const buildingMirror = (globalThis as Record<symbol, unknown>)[Symbol.for("solv.buildingMirror")] === true;
  if (missing.length && !buildingMirror) {
    fail(
      `NETWORK=${NETWORK} needs the mock's addresses; missing ${missing.join(", ")}. ` +
        "Export the line npm run mirror printed for this rehearsal.",
    );
  }
  for (const name of MIRROR_VARS) refuseSolvAddress(name, env[name]);
  return {
    adapter: env.MIRROR_ADAPTER ?? "",
    token: env.MIRROR_TOKEN ?? "",
    endpoint: LZ_ENDPOINT,
    currentOwner: env.MIRROR_OWNER ?? "",
  };
}

// Real mainnet never takes a mock. A MIRROR_* left over from a rehearsal means the terminal is
// set up for something else: stop rather than guess.
if (!REHEARSAL) {
  const stray = Object.keys(process.env).filter((name) => name.startsWith("MIRROR_"));
  if (stray.length) fail(`NETWORK=mainnet, but ${stray.join(", ")} is set (left from a rehearsal?). Unset it.`);
}

export const {
  adapter: ADAPTER,
  token: TOKEN,
  endpoint: ENDPOINT,
  currentOwner: CURRENT_OWNER,
} = REHEARSAL ? mirror() : SOLV_MAINNET;

/** One line that says which mode a script runs in. Rehearsal modes print it first. */
export const MODE_BANNER = {
  mainnet: "MAINNET: Solv's real adapter, token and owner.",
  "mainnet-rehearsal":
    "MAINNET REHEARSAL: real Starknet mainnet transactions that cost STRK, against the mock adapter and token, not Solv's.",
  sepolia: "SEPOLIA: testnet, against the mock adapter and token.",
}[NETWORK];

/** 72 hours, the same as Solv's Ethereum TimelockController. */
export const MIN_DELAY = 72 * 60 * 60;

/** Stand-in until Solv and LayerZero agree on a multisig. Scripts that send refuse it. */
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
