// Read-only check of who controls SolvBTC's Starknet OFT, before or after the migration.
//
//   npm run verify -- --expect before
//   SOLV_TIMELOCK=0x... SOLV_MULTISIG=0x... npm run verify -- --expect after
import { parseArgs } from "node:util";
import {
  ADAPTER,
  CURRENT_OWNER,
  ENDPOINT,
  EXPECTED_TIMELOCK_CLASS_HASH,
  MIN_DELAY,
  MULTISIG,
  NETWORK,
  Roles,
  TIMELOCK,
  TOKEN,
  isPlaceholder,
} from "./config.js";
import { call, callBool, classHashAt, sameAddress } from "./chain.js";
import { expectedTimelockAddress } from "./timelock.js";

const { values } = parseArgs({ options: { expect: { type: "string", default: "after" } } });
const after = values.expect === "after";
if (!after && values.expect !== "before") throw new Error("--expect must be before or after");
const timelock = TIMELOCK;
if (after && (!timelock || isPlaceholder(MULTISIG))) throw new Error("--expect after needs SOLV_TIMELOCK and SOLV_MULTISIG");

type Check = { label: string; expected: unknown; actual: () => Promise<unknown> };
const checks: Check[] = [];
const check = (label: string, expected: unknown, actual: () => Promise<unknown>) =>
  checks.push({ label, expected, actual });

const hasRole = (contract: string, role: string, who: string) => () =>
  callBool(contract, "has_role", [role, who]);
const address = (contract: string, entrypoint: string, calldata: string[] = []) => async () =>
  (await call(contract, entrypoint, calldata))[0];

const controller = after ? timelock! : CURRENT_OWNER;

// Adapter
check("adapter owner", controller, address(ADAPTER, "owner"));
check("adapter DEFAULT_ADMIN: current owner", !after, hasRole(ADAPTER, Roles.DEFAULT_ADMIN, CURRENT_OWNER));
if (timelock) check("adapter DEFAULT_ADMIN: timelock", after, hasRole(ADAPTER, Roles.DEFAULT_ADMIN, timelock));
if (!isPlaceholder(MULTISIG)) check("adapter PAUSE_MANAGER: multisig", after, hasRole(ADAPTER, Roles.PAUSE_MANAGER, MULTISIG));
check("adapter PAUSE_MANAGER: current owner", false, hasRole(ADAPTER, Roles.PAUSE_MANAGER, CURRENT_OWNER));
// Only the timelock may hold these: any other holder could act without the delay.
for (const role of ["RATE_LIMITER_MANAGER", "FEE_MANAGER", "UPGRADE_MANAGER"] as const) {
  check(`adapter ${role}: current owner`, false, hasRole(ADAPTER, Roles[role], CURRENT_OWNER));
  if (!isPlaceholder(MULTISIG)) check(`adapter ${role}: multisig`, false, hasRole(ADAPTER, Roles[role], MULTISIG));
}

// LayerZero endpoint
check("endpoint delegate", controller, address(ENDPOINT, "get_delegate", [ADAPTER]));

// Token
check("token governance admin: current owner", !after, () => callBool(TOKEN, "is_governance_admin", [CURRENT_OWNER]));
if (timelock) check("token governance admin: timelock", after, () => callBool(TOKEN, "is_governance_admin", [timelock]));
// Only the timelock may become an upgrade governor: the token's upgrade delay is 0.
check("token upgrade governor: current owner", false, () => callBool(TOKEN, "is_upgrade_governor", [CURRENT_OWNER]));
if (!isPlaceholder(MULTISIG)) check("token upgrade governor: multisig", false, () => callBool(TOKEN, "is_upgrade_governor", [MULTISIG]));
check("token upgrade delay (seconds)", 0n, async () => BigInt((await call(TOKEN, "get_upgrade_delay"))[0]));

// Timelock
if (timelock) {
  check("timelock class hash = reviewed", EXPECTED_TIMELOCK_CLASS_HASH, () => classHashAt(timelock));
  const delay = BigInt((await call(timelock, "get_min_delay"))[0]);
  // Rehearsals on Sepolia may use a shorter delay; mainnet must be exactly 72h.
  if (NETWORK === "mainnet") check("timelock min delay (seconds)", BigInt(MIN_DELAY), async () => delay);
  else console.log(`INFO  timelock min delay ${delay}s (rehearsal)`);
  check("timelock DEFAULT_ADMIN: itself", true, hasRole(timelock, Roles.DEFAULT_ADMIN, timelock));
  check("timelock DEFAULT_ADMIN: current owner", false, hasRole(timelock, Roles.DEFAULT_ADMIN, CURRENT_OWNER));
  check("timelock EXECUTOR: anyone (zero address)", false, hasRole(timelock, Roles.EXECUTOR, "0x0"));
  if (!isPlaceholder(MULTISIG)) {
    // The address commits to the constructor: the multisig as sole proposer and executor, no admin.
    check("timelock address = deployed for multisig", expectedTimelockAddress(delay, MULTISIG), async () => timelock);
    check("timelock DEFAULT_ADMIN: multisig", false, hasRole(timelock, Roles.DEFAULT_ADMIN, MULTISIG));
    for (const role of ["PROPOSER", "CANCELLER", "EXECUTOR"] as const) {
      check(`timelock ${role}: multisig`, true, hasRole(timelock, Roles[role], MULTISIG));
    }
  }
}

let failures = 0;
for (const { label, expected, actual } of checks) {
  const got = await actual();
  const ok =
    typeof expected === "string" && typeof got === "string"
      ? sameAddress(expected, got)
      : expected === got;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label.padEnd(42)} expected ${String(expected)}  got ${String(got)}`);
}
if (isPlaceholder(MULTISIG)) console.log("NOTE  SOLV_MULTISIG not set: multisig checks skipped");
console.log(`\n${checks.length - failures}/${checks.length} checks passed (expecting state ${values.expect} migration)`);
process.exit(failures ? 1 : 0);
