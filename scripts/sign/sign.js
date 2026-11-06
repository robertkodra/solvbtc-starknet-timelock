// Timelock signer: loads a scripts/out/*.json file, shows its calls, and asks a browser wallet to
// sign them. Plain browser JavaScript with no dependencies. It talks to wallets through the
// Starknet wallet API (wallet_requestAccounts, wallet_requestChainId, wallet_addInvokeTransaction)
// and never handles a key.
"use strict";

const NETWORK_NAMES = { "0x534e5f4d41494e": "mainnet", "0x534e5f5345504f4c4941": "sepolia" };
const VOYAGER_TX = { mainnet: "https://voyager.online/tx/", sepolia: "https://sepolia.voyager.online/tx/" };

const state = { config: null, wallet: null, account: null, chainId: null, file: null, action: null };
const listening = new WeakSet();
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child !== "" && child != null) node.append(child instanceof Node ? child : String(child));
  return node;
}
const note = (kind, text) => el("p", { class: `note ${kind}` }, text);
const hex = (value) => "0x" + BigInt(value).toString(16);
const same = (a, b) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Chain ids arrive as hex ("0x534e…") or, from older wallets, as text ("SN_SEPOLIA"). */
function chainHex(id) {
  try {
    return hex(id);
  } catch {
    return "0x" + [...String(id)].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  }
}

/** The configured name of an address, e.g. "adapter" or "multisig". */
function nameOf(address) {
  for (const [name, known] of Object.entries(state.config.addresses)) if (same(address, known)) return name;
  return null;
}

/** A readable hint for a felt: a known address, or a short string such as a role name. */
function hint(felt) {
  const name = nameOf(felt);
  if (name) return name;
  let n;
  try {
    n = BigInt(felt);
  } catch {
    return "";
  }
  let text = "";
  while (n > 0n) {
    const code = Number(n & 0xffn);
    if (code < 32 || code > 126) return "";
    text = String.fromCharCode(code) + text;
    n >>= 8n;
  }
  return text.length >= 3 ? `"${text}"` : "";
}

const isCall = (c) =>
  c && typeof c.contractAddress === "string" && typeof c.entrypoint === "string" && Array.isArray(c.calldata);

/** migration.json (an array of calls), op-*.json (schedule / execute / cancel), or {calls}. */
function parse(name, json) {
  const dryRun = name.includes(".dry-run");
  if (Array.isArray(json) && json.length && json.every(isCall)) {
    return { name, dryRun, title: "Handover multicall", signer: "owner", actions: { sign: json } };
  }
  if (json && json.multisig && isCall(json.multisig.schedule)) {
    const { schedule, execute, cancel } = json.multisig;
    return {
      name,
      dryRun,
      title: json.description,
      signer: "multisig",
      op: json,
      actions: { schedule: [schedule], execute: [execute], cancel: [cancel] },
    };
  }
  if (json && Array.isArray(json.calls) && json.calls.length && json.calls.every(isCall)) {
    return { name, dryRun, title: json.description ?? name, signer: null, actions: { sign: json.calls } };
  }
  throw new Error("not a migration.json, op-*.json or {\"calls\": [...]} file");
}

function renderCall(call, index) {
  const target = nameOf(call.contractAddress) ?? "contract";
  return el(
    "div",
    { class: "call" },
    el("h3", {}, `${index + 1}. ${target}.${call.entrypoint}`),
    el("div", { class: "mono muted" }, call.contractAddress),
    call.calldata.length
      ? el(
          "ol",
          { class: "felts mono" },
          call.calldata.map((felt) => {
            const h = hint(felt);
            return el("li", {}, String(felt), h ? el("span", { class: "muted" }, `   ${h}`) : "");
          }),
        )
      : el("p", { class: "muted" }, "No arguments."),
  );
}

function renderInner(call) {
  return el(
    "div",
    { class: "call" },
    el("h3", {}, `${nameOf(call.to) ?? "contract"}.${call.entrypoint}`),
    el("div", { class: "mono muted" }, call.to),
    el("pre", { class: "mono" }, JSON.stringify(call.args ?? call.calldata ?? {}, null, 2)),
  );
}

function problems() {
  const file = state.file;
  const list = [];
  if (file.dryRun) list.push(["bad", "This is a dry-run file with placeholders: it can't be signed."]);
  if (!state.account) {
    list.push(["bad", "Connect a wallet first."]);
  } else {
    if (!same(chainHex(state.chainId), state.config.chainId)) {
      const on = NETWORK_NAMES[chainHex(state.chainId)] ?? state.chainId;
      list.push(["bad", `The wallet is on ${on}, but this page is set up for ${state.config.network}. Switch networks in the wallet, then reconnect.`]);
    }
    const expected = file.signer && state.config.addresses[file.signer];
    if (file.signer && !expected) {
      list.push(["warn", `No ${file.signer} address is configured, so the signer can't be checked.`]);
    } else if (expected && !same(state.account, expected)) {
      list.push(["warn", `The connected account isn't the ${file.signer} (${expected}). The transaction will most likely fail.`]);
    }
  }
  if (state.config.network === "mainnet") list.push(["warn", "Mainnet: this transaction is real."]);
  return list;
}

function renderChecks() {
  const list = problems();
  $("checks").replaceChildren(
    ...(list.length ? list.map(([kind, text]) => note(kind, text)) : [note("ok", "Network and signer match.")]),
  );
  $("send").disabled = list.some(([kind]) => kind === "bad");
}

function renderFile() {
  const file = state.file;
  $("review").hidden = false;
  $("sendBox").hidden = false;
  $("summary").replaceChildren(
    el("p", {}, el("b", {}, file.title), "  ", el("span", { class: "muted" }, `(${file.name})`)),
    file.op
      ? el(
          "p",
          { class: "muted mono" },
          `operation ${file.op.operationId} · delay ${file.op.delaySeconds}s · status when generated: ${file.op.status}`,
        )
      : "",
  );
  const actions = Object.keys(file.actions);
  if (!actions.includes(state.action)) state.action = actions[0];
  $("actions").replaceChildren(
    ...(actions.length > 1
      ? actions.map((action) =>
          el(
            "button",
            { "aria-pressed": String(action === state.action), onclick: () => ((state.action = action), renderFile()) },
            action,
          ),
        )
      : []),
  );
  const calls = file.actions[state.action];
  $("calls").replaceChildren(
    el("p", { class: "muted" }, `${plural(calls.length, "call")} in one transaction:`),
    ...calls.map(renderCall),
  );
  $("inner").replaceChildren(
    ...(file.op && state.action !== "cancel"
      ? [el("h3", {}, "What the timelock will run once the delay has passed"), ...file.op.calls.map(renderInner)]
      : []),
  );
  $("result").replaceChildren();
  renderChecks();
}

function load(name, text) {
  try {
    state.file = parse(name, JSON.parse(text));
    state.action = null;
    for (const button of $("files").querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.textContent === name));
    }
    renderFile();
  } catch (error) {
    state.file = null;
    $("review").hidden = false;
    $("sendBox").hidden = true;
    $("summary").replaceChildren(note("bad", `${name}: ${error.message}`));
    for (const id of ["actions", "calls", "inner"]) $(id).replaceChildren();
  }
}

function wallets() {
  const found = new Map();
  for (const key of Object.keys(window)) {
    if (!key.startsWith("starknet")) continue;
    const wallet = window[key];
    if (wallet && typeof wallet === "object" && (typeof wallet.request === "function" || typeof wallet.enable === "function")) {
      found.set(wallet.id ?? key, wallet);
    }
  }
  return [...found.values()];
}

function renderWallets() {
  const list = wallets();
  $("wallets").replaceChildren(
    ...(list.length
      ? list.map((wallet) => el("button", { onclick: () => connect(wallet) }, `Connect ${wallet.name ?? wallet.id}`))
      : [el("span", { class: "muted" }, "No Starknet wallet found in this browser. Install or unlock one, then reload.")]),
  );
}

async function connect(wallet) {
  try {
    let accounts;
    let chainId;
    if (typeof wallet.request === "function") {
      accounts = await wallet.request({ type: "wallet_requestAccounts" });
      chainId = await wallet.request({ type: "wallet_requestChainId" });
    } else {
      accounts = await wallet.enable();
      chainId = wallet.chainId ?? (await wallet.account?.getChainId?.());
    }
    if (!accounts?.length) throw new Error("the wallet returned no account");
    state.wallet = wallet;
    state.account = accounts[0];
    state.chainId = chainId;
    const known = nameOf(state.account);
    $("account").replaceChildren(
      `Connected ${wallet.name ?? wallet.id}: `,
      el("span", { class: "mono" }, state.account),
      known ? ` (${known})` : "",
      ` · ${NETWORK_NAMES[chainHex(chainId)] ?? chainId}`,
    );
    if (typeof wallet.on === "function" && !listening.has(wallet)) {
      listening.add(wallet);
      wallet.on("accountsChanged", () => connect(wallet));
      wallet.on("networkChanged", () => connect(wallet));
    }
  } catch (error) {
    $("account").replaceChildren(note("bad", `Couldn't connect: ${error?.message ?? error}`));
  }
  if (state.file) renderChecks();
}

async function sign() {
  const file = state.file;
  const calls = file.actions[state.action];
  const what = `${state.config.network.toUpperCase()}: ${file.title}, ${state.action}, ${plural(calls.length, "call")}, from ${state.account}`;
  if (!window.confirm(`Ask the wallet to sign this?\n\n${what}`)) return;
  $("send").disabled = true;
  $("result").replaceChildren(note("warn", "Waiting for the wallet…"));
  try {
    let result;
    if (typeof state.wallet.request === "function") {
      result = await state.wallet.request({
        type: "wallet_addInvokeTransaction",
        params: {
          calls: calls.map((c) => ({ contract_address: hex(c.contractAddress), entry_point: c.entrypoint, calldata: c.calldata.map(hex) })),
        },
      });
    } else {
      result = await state.wallet.account.execute(calls);
    }
    const hash = result.transaction_hash;
    $("result").replaceChildren(
      note("ok", "Submitted to the wallet. From a multisig, it runs once enough signers confirm it in their wallets."),
      el("p", { class: "mono" }, el("a", { href: VOYAGER_TX[state.config.network] + hash, target: "_blank", rel: "noopener" }, hash)),
    );
  } catch (error) {
    $("result").replaceChildren(note("bad", `Wallet error: ${error?.message ?? error}`));
  } finally {
    renderChecks();
  }
}

async function init() {
  state.config = await (await fetch("/config.json")).json();
  const banner = $("network");
  banner.textContent = `Network: ${state.config.network}`;
  if (state.config.network === "mainnet") banner.classList.add("mainnet");
  banner.after(
    el(
      "p",
      { class: "muted mono" },
      Object.entries(state.config.addresses).map(([name, address]) => el("span", {}, `${name} ${address}`, el("br"))),
    ),
  );

  renderWallets();
  setTimeout(renderWallets, 1000); // some wallets inject after the page loads

  const names = await (await fetch("/out/")).json();
  $("files").replaceChildren(
    ...(names.length
      ? names.map((name) =>
          el("button", { onclick: async () => load(name, await (await fetch(`/out/${encodeURIComponent(name)}`)).text()) }, name),
        )
      : [el("span", { class: "muted" }, "None yet: run npm run migration or npm run op first.")]),
  );
  $("picker").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (file) load(file.name, await file.text());
  });
  $("send").addEventListener("click", sign);
}

init();
