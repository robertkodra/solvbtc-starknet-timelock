// Serves the signing page on localhost. It shows the calls in a scripts/out/*.json file (the
// mock's deployment, the handover multicall, an operation's schedule / execute / cancel, or the
// multisig's pause or unpause) and asks a browser wallet to sign them. No key ever reaches the
// page or this process: the wallet signs.
//
//   NETWORK=mainnet-rehearsal MIRROR_...=0x... SOLV_MULTISIG=0x... SOLV_TIMELOCK=0x... npm run sign
//     → http://localhost:5174
//
// The mode and known addresses come from config.ts and the same environment variables as the
// other scripts. The page refuses to send if the wallet is on another chain, or the file was
// built for another NETWORK.
import fs from "node:fs";
import http from "node:http";
import { constants } from "starknet";
import {
  ADAPTER,
  CHAIN,
  CHAIN_ID,
  CURRENT_OWNER,
  ENDPOINT,
  MODE_BANNER,
  MULTISIG,
  NETWORK,
  REHEARSAL,
  SOLV_MAINNET,
  TIMELOCK,
  TOKEN,
  isPlaceholder,
} from "./config.js";
import "./chain.js"; // checks the RPC's chain, and that a rehearsal isn't given the real timelock

const PORT = Number(process.env.SIGN_PORT ?? 5174);
const PAGE_DIR = new URL("../sign/", import.meta.url);
const OUT_DIR = new URL("../out/", import.meta.url);
const PAGE_FILES: Record<string, [file: string, type: string]> = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/sign.js": ["sign.js", "text/javascript; charset=utf-8"],
  "/sign.css": ["sign.css", "text/css; charset=utf-8"],
};

const config = {
  network: NETWORK,
  chain: CHAIN,
  chainId: CHAIN_ID,
  rehearsal: REHEARSAL,
  banner: MODE_BANNER,
  // A mainnet rehearsal must never sign a call to Solv's real contracts: the page blocks them.
  solv: NETWORK === "mainnet-rehearsal" ? SOLV_MAINNET : null,
  addresses: {
    adapter: ADAPTER,
    token: TOKEN,
    endpoint: ENDPOINT,
    owner: CURRENT_OWNER,
    ...(TIMELOCK ? { timelock: TIMELOCK } : {}),
    ...(isPlaceholder(MULTISIG) ? {} : { multisig: MULTISIG }),
    // mirror.json deploys the mock through the Universal Deployer.
    ...(REHEARSAL ? { udc: constants.UDC.ADDRESS } : {}),
  },
};

function outFiles(): string[] {
  if (!fs.existsSync(OUT_DIR)) return [];
  return fs.readdirSync(OUT_DIR).filter((name) => name.endsWith(".json")).sort();
}

const server = http.createServer((req, res) => {
  const reply = (status: number, type: string, body: string | Buffer) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(body);
  };
  // Only this machine, by name: guards against other sites reaching the server via DNS rebinding.
  const host = req.headers.host ?? "";
  if (host !== `localhost:${PORT}` && host !== `127.0.0.1:${PORT}`) return reply(403, "text/plain", "forbidden");
  if (req.method !== "GET") return reply(405, "text/plain", "GET only");

  const { pathname } = new URL(req.url ?? "/", `http://${host}`);
  const page = PAGE_FILES[pathname];
  if (page) return reply(200, page[1], fs.readFileSync(new URL(page[0], PAGE_DIR)));
  if (pathname === "/config.json") return reply(200, "application/json", JSON.stringify(config));
  if (pathname === "/out/") return reply(200, "application/json", JSON.stringify(outFiles()));
  const name = decodeURIComponent(pathname.slice("/out/".length));
  if (pathname.startsWith("/out/") && outFiles().includes(name)) {
    return reply(200, "application/json", fs.readFileSync(new URL(name, OUT_DIR)));
  }
  reply(404, "text/plain", "not found");
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Signing page for ${NETWORK} (${CHAIN}): http://localhost:${PORT}`);
  console.log(`Files from scripts/out/: ${outFiles().join(", ") || "none yet"}`);
  console.log("Ctrl+C to stop.");
});
