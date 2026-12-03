// Writes the multisig's pause and unpause calls on the adapter for the signing page. These skip
// the timelock: PAUSE_MANAGER_ROLE is the multisig's own seat, so either takes effect at once.
//
//   SOLV_MULTISIG=0x... npm run pause-calls   → scripts/out/pause.json and unpause.json
//
// Each file names the multisig as its signer, so the page checks the connected account.
import fs from "node:fs";
import { ADAPTER, MULTISIG, NETWORK, Roles, isPlaceholder } from "./config.js";
import { callBool } from "./chain.js";

const out = new URL("../out/", import.meta.url);
fs.mkdirSync(out, { recursive: true });
for (const entrypoint of ["pause", "unpause"]) {
  const file = {
    description: `Multisig ${entrypoint}s the adapter`,
    network: NETWORK,
    signer: "multisig",
    calls: [{ contractAddress: ADAPTER, entrypoint, calldata: [] }],
  };
  fs.writeFileSync(new URL(`${entrypoint}.json`, out), JSON.stringify(file, null, 2) + "\n");
}

console.log(`Adapter        ${ADAPTER} (${NETWORK})`);
console.log(`Paused now     ${(await callBool(ADAPTER, "is_paused", [])) ? "yes" : "no"}`);
if (isPlaceholder(MULTISIG)) {
  console.log("NOTE           SOLV_MULTISIG not set: the page can't check the signer");
} else {
  const holds = await callBool(ADAPTER, "has_role", [Roles.PAUSE_MANAGER, MULTISIG]);
  console.log(`PAUSE_MANAGER  ${holds ? "held" : "not held"} by multisig ${MULTISIG}`);
}
console.log("Written to     scripts/out/pause.json, scripts/out/unpause.json");
