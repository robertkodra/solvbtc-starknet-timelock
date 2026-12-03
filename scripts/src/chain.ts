// Read-only helpers over a Starknet RPC. Importing this also runs the checks every networked
// script needs before it does anything: the RPC serves the right chain, and a rehearsal can't
// reach the real mainnet timelock.
import { num, RpcProvider, shortString, type BigNumberish } from "starknet";
import { CHAIN_ID, MIN_DELAY, MODE_BANNER, MULTISIG, NETWORK, REHEARSAL, RPC_URL, TIMELOCK, isPlaceholder } from "./config.js";
import { expectedTimelockAddress } from "./timelock.js";

export const provider = new RpcProvider({ nodeUrl: RPC_URL });

// A Sepolia run against a mainnet RPC (or the reverse) must stop before it signs anything.
const chainId = await provider.getChainId();
if (BigInt(chainId) !== BigInt(CHAIN_ID)) {
  throw new Error(`${RPC_URL} serves ${shortString.decodeShortString(chainId)}, but NETWORK is ${NETWORK}.`);
}

if (REHEARSAL) {
  console.log(`${MODE_BANNER}\n`);
  // The address commits to the multisig and the delay, so with the same multisig only the 72h
  // timelock is the real one. A rehearsal never touches it.
  if (TIMELOCK && !isPlaceholder(MULTISIG) && sameAddress(TIMELOCK, expectedTimelockAddress(MIN_DELAY, MULTISIG))) {
    console.error(`SOLV_TIMELOCK ${TIMELOCK} is the 72h timelock for this multisig, the one for the real handover. A rehearsal uses its own, shorter delay.`);
    process.exit(1);
  }
}

export async function call(
  contractAddress: string,
  entrypoint: string,
  calldata: BigNumberish[] = [],
): Promise<string[]> {
  return provider.callContract({ contractAddress, entrypoint, calldata });
}

export async function callBool(address: string, entrypoint: string, calldata: BigNumberish[]) {
  return BigInt((await call(address, entrypoint, calldata))[0]) === 1n;
}

export async function classHashAt(address: string): Promise<string | undefined> {
  try {
    return num.toHex(await provider.getClassHashAt(address));
  } catch {
    return undefined;
  }
}

export function sameAddress(a: BigNumberish, b: BigNumberish): boolean {
  return BigInt(a) === BigInt(b);
}
