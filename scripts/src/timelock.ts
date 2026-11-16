// Encodes OpenZeppelin TimelockController (Cairo v4.0.1) operations, and the timelock's own
// deployment.
import { hash, num, type BigNumberish, type Call } from "starknet";
import { EXPECTED_TIMELOCK_CLASS_HASH, READINESS_SALT, TIMELOCK_SALT } from "./config.js";

/** `(min_delay, proposers: [multisig], executors: [multisig], admin: 0)`, serialized. */
export function timelockConstructorCalldata(minDelay: BigNumberish, multisig: string): string[] {
  return [minDelay, 1, multisig, 1, multisig, 0].map((felt) => num.toHex(felt));
}

/**
 * Where `deploy` puts the timelock: a UDC deployment with a fixed salt and no deployer in the
 * address. The address therefore commits to the reviewed class and to the constructor
 * arguments: the delay, the multisig as sole proposer and executor, and no outside admin.
 */
export function expectedTimelockAddress(minDelay: BigNumberish, multisig: string): string {
  return num.toHex(
    hash.calculateContractAddressFromHash(
      TIMELOCK_SALT,
      EXPECTED_TIMELOCK_CLASS_HASH,
      timelockConstructorCalldata(minDelay, multisig),
      0,
    ),
  );
}

/** A delay for people: 259200 → "72h", 600 → "10m", 5430 → "1h 30m 30s". */
export function readableDelay(seconds: number): string {
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return `${seconds}s`;
  const parts = [
    [Math.floor(seconds / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "m"],
    [seconds % 60, "s"],
  ] as const;
  return parts
    .filter(([n]) => n)
    .map(([n, unit]) => `${n}${unit}`)
    .join(" ");
}

export interface TimelockCall {
  to: string;
  selector: string;
  calldata: string[];
}

export function toTimelockCall(call: Call): TimelockCall {
  return {
    to: num.toHex(call.contractAddress),
    selector: hash.getSelectorFromName(call.entrypoint),
    calldata: ((call.calldata ?? []) as BigNumberish[]).map((felt) => num.toHex(felt)),
  };
}

function serializeCalls(calls: TimelockCall[]): string[] {
  return [
    num.toHex(calls.length),
    ...calls.flatMap((c) => [c.to, c.selector, num.toHex(c.calldata.length), ...c.calldata]),
  ];
}

/**
 * Operation id, matching `hash_operation_batch`: a Pedersen chain from 0 over the
 * Span<Call>, predecessor and salt. A single-call op is a batch of one, so `hash_operation`
 * gives the same id.
 */
export function operationId(calls: TimelockCall[], predecessor: string, salt: string): string {
  const felts = [...serializeCalls(calls), num.toHex(predecessor), num.toHex(salt)];
  return felts.reduce((state, felt) => hash.computePedersenHash(state, felt), "0x0");
}

/**
 * Id of ops/readiness.json: the timelock calling its own `get_min_delay`, harmless if ever
 * executed. Only the multisig can schedule it, so a pending readiness op proves the multisig's
 * signers can operate the timelock before any seat is handed over.
 */
export function readinessOperationId(timelock: string): string {
  const call = { to: num.toHex(timelock), selector: hash.getSelectorFromName("get_min_delay"), calldata: [] };
  return operationId([call], "0x0", READINESS_SALT);
}

/** Calls for the multisig to submit to the timelock. */
export function timelockPayloads(
  timelock: string,
  calls: TimelockCall[],
  predecessor: string,
  salt: string,
  delay: number,
) {
  const single = calls.length === 1;
  const body = single
    ? [calls[0].to, calls[0].selector, num.toHex(calls[0].calldata.length), ...calls[0].calldata]
    : serializeCalls(calls);
  const id = operationId(calls, predecessor, salt);
  const tail = [num.toHex(predecessor), num.toHex(salt)];
  return {
    id,
    schedule: {
      contractAddress: timelock,
      entrypoint: single ? "schedule" : "schedule_batch",
      calldata: [...body, ...tail, num.toHex(delay)],
    },
    execute: {
      contractAddress: timelock,
      entrypoint: single ? "execute" : "execute_batch",
      calldata: [...body, ...tail],
    },
    cancel: { contractAddress: timelock, entrypoint: "cancel", calldata: [id] },
  };
}
