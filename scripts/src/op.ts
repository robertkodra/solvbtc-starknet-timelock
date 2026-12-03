// Turns an operation spec (ops/*.json) into the schedule / execute / cancel calls the multisig
// submits to the timelock.
//
//   SOLV_TIMELOCK=0x... npm run op -- ops/examples/raise-ethereum-outbound-limit.json
//   npm run op -- ops/examples/raise-ethereum-outbound-limit.json --dry-run   (no timelock yet; a spec that targets `timelock` still needs SOLV_TIMELOCK)
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { CairoCustomEnum, CallData, num, shortString, type Abi, type Call } from "starknet";
import { MIN_DELAY, NETWORK, TIMELOCK, resolveTarget } from "./config.js";
import { call, provider } from "./chain.js";
import { readableDelay, timelockPayloads, toTimelockCall } from "./timelock.js";

type SpecCall = {
  to: string;
  entrypoint: string;
  /** Named Cairo arguments, encoded with the target's on-chain ABI. */
  args?: Record<string, unknown>;
  /** Or raw felts, used as is. */
  calldata?: string[];
};
type Spec = {
  description: string;
  calls: SpecCall[];
  salt?: string;
  predecessor?: string;
  delay?: number;
};

const { values, positionals } = parseArgs({
  options: { "dry-run": { type: "boolean" } },
  allowPositionals: true,
});
const specPath = positionals[0];
if (!specPath) throw new Error("Usage: npm run op -- <spec.json> [--dry-run]");
const spec: Spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
const dryRun = values["dry-run"] ?? false;

const timelock =
  TIMELOCK ?? (dryRun ? shortString.encodeShortString("SOLV_TIMELOCK_PLACEHOLDER") : undefined);
if (!timelock) throw new Error("Set SOLV_TIMELOCK (or pass --dry-run)");

// The deployed timelock's own minimum is authoritative; dry runs assume the planned 72h.
const minDelay = dryRun ? MIN_DELAY : Number(BigInt((await call(timelock, "get_min_delay"))[0]));
const delay = spec.delay ?? minDelay;
if (delay < minDelay) throw new Error(`delay ${delay}s is below the timelock minimum ${minDelay}s`);
const salt = spec.salt ?? "0x0";
const predecessor = spec.predecessor ?? "0x0";

/** `{"$enum": "Outbound"}` or `{"$enum": {"Variant": value}}` becomes a CairoCustomEnum. */
function withEnums(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withEnums);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if ("$enum" in obj) {
      const variant = obj.$enum;
      return new CairoCustomEnum(
        typeof variant === "string" ? { [variant]: {} } : (withEnums(variant) as object),
      );
    }
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, withEnums(v)]));
  }
  return value;
}

const abiCache = new Map<string, Abi>();
async function abiOf(address: string): Promise<Abi> {
  if (!abiCache.has(address)) {
    const cls = await provider.getClassAt(address);
    abiCache.set(address, typeof cls.abi === "string" ? JSON.parse(cls.abi) : cls.abi);
  }
  return abiCache.get(address)!;
}

const calls: Call[] = [];
for (const c of spec.calls) {
  const contractAddress = resolveTarget(c.to);
  const calldata = c.calldata
    ? c.calldata
    : new CallData(await abiOf(contractAddress)).compile(c.entrypoint, withEnums(c.args ?? {}) as never);
  calls.push({ contractAddress, entrypoint: c.entrypoint, calldata });
}

const timelockCalls = calls.map(toTimelockCall);
const payloads = timelockPayloads(timelock, timelockCalls, predecessor, salt, delay);

// Once the timelock exists, confirm it computes the same id and report where the op stands.
let status = "timelock not deployed (dry run)";
if (!dryRun) {
  const [onchainId] = await call(timelock, "hash_operation_batch", [
    num.toHex(timelockCalls.length),
    ...timelockCalls.flatMap((c) => [c.to, c.selector, num.toHex(c.calldata.length), ...c.calldata]),
    predecessor,
    salt,
  ]);
  if (BigInt(onchainId) !== BigInt(payloads.id)) {
    throw new Error(`operation id mismatch: local ${payloads.id}, timelock ${onchainId}`);
  }
  const [readyAt] = await call(timelock, "get_timestamp", [payloads.id]);
  const t = BigInt(readyAt);
  status =
    t === 0n ? "not scheduled" : t === 1n ? "done" : `scheduled, executable from ${new Date(Number(t) * 1000).toISOString()}`;
}

const result = {
  description: spec.description,
  network: NETWORK,
  timelock,
  delaySeconds: delay,
  operationId: payloads.id,
  status,
  calls: spec.calls.map((c, i) => ({ ...c, to: calls[i].contractAddress, encoded: timelockCalls[i] })),
  multisig: { schedule: payloads.schedule, execute: payloads.execute, cancel: payloads.cancel },
};

const outDir = new URL("../out/", import.meta.url);
fs.mkdirSync(outDir, { recursive: true });
const outFile = new URL(`op-${path.basename(specPath, ".json")}${dryRun ? ".dry-run" : ""}.json`, outDir);
fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + "\n");

console.log(`${spec.description}`);
console.log(`  operation id  ${payloads.id}`);
console.log(`  delay         ${delay}s (${readableDelay(delay)})`);
console.log(`  status        ${status}`);
console.log(`  multisig      1) ${payloads.schedule.entrypoint} now  2) ${payloads.execute.entrypoint} after the delay`);
console.log(`  written to    scripts/out/${path.basename(outFile.pathname)}`);
