// Kiriman demo frontend — Stellar testnet, no wallet extension needed.
// Two demo keypairs live in localStorage (sender + family), funded by Friendbot.
import {
  Keypair, Networks, TransactionBuilder, Operation, Address,
  rpc, nativeToScVal, scValToNative, BASE_FEE,
} from "@stellar/stellar-sdk";

const CONTRACT = "CB5P3PG7P6BY4YRNKBDWLBJGIEVNPUHOPG5ZQEOSMXM65VZRKZO6KOZ5";
const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"; // native XLM on testnet
const RPC_URL = "https://soroban-testnet.stellar.org";
const HORIZON = "https://horizon-testnet.stellar.org";
const server = new rpc.Server(RPC_URL);
const $ = (id) => document.getElementById(id);
const STROOP = 10_000_000n;

function log(msg, hash) {
  const el = $("log");
  const line = document.createElement("div");
  line.textContent = `${new Date().toLocaleTimeString()}  ${msg} `;
  if (hash) {
    const a = document.createElement("a");
    a.href = `https://stellar.expert/explorer/testnet/tx/${hash}`;
    a.target = "_blank"; a.rel = "noopener"; a.textContent = "tx ↗";
    line.appendChild(a);
  }
  el.prepend(line);
}

function loadWallet(name) {
  const saved = localStorage.getItem(`kiriman-${name}`);
  if (saved) return Keypair.fromSecret(saved);
  const kp = Keypair.random();
  localStorage.setItem(`kiriman-${name}`, kp.secret());
  return kp;
}
let sender = loadWallet("sender");
let family = loadWallet("family");

async function balance(pub) {
  const r = await fetch(`${HORIZON}/accounts/${pub}`);
  if (!r.ok) return null;
  const d = await r.json();
  const native = d.balances.find((b) => b.asset_type === "native");
  return native ? Number(native.balance) : 0;
}

async function refreshBalances() {
  $("senderAddr").textContent = sender.publicKey();
  $("familyAddr").textContent = family.publicKey();
  const [s, f] = await Promise.all([balance(sender.publicKey()), balance(family.publicKey())]);
  $("senderBal").textContent = s === null ? "unfunded" : s.toLocaleString(undefined, { maximumFractionDigits: 2 });
  $("familyBal").textContent = f === null ? "unfunded" : f.toLocaleString(undefined, { maximumFractionDigits: 2 });
  return { s, f };
}

async function fund(kp, label) {
  if ((await balance(kp.publicKey())) !== null) return;
  log(`Funding ${label} via Friendbot…`);
  const r = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!r.ok) throw new Error(`Friendbot failed for ${label} (${r.status}). Try again in a minute.`);
}

const addr = (a) => new Address(a).toScVal();
const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
const u32 = (n) => nativeToScVal(n, { type: "u32" });
const invoke = (fn, args) => Operation.invokeContractFunction({ contract: CONTRACT, function: fn, args });

async function buildTx(kp, op) {
  const account = await server.getAccount(kp.publicKey());
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(60).build();
}

// Read-only contract call via simulation.
async function read(fn, args) {
  const tx = await buildTx(sender, invoke(fn, args));
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return scValToNative(sim.result.retval);
}

async function submit(kp, op) {
  const tx = await buildTx(kp, op);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error("Transaction rejected by the network.");
  let got = await server.getTransaction(sent.hash);
  while (got.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 1500));
    got = await server.getTransaction(sent.hash);
  }
  if (got.status !== "SUCCESS") throw new Error(`Transaction ${got.status}.`);
  return { hash: sent.hash, value: got.returnValue ? scValToNative(got.returnValue) : null };
}

const fmtXlm = (stroops) => (Number(BigInt(stroops)) / 1e7).toLocaleString(undefined, { maximumFractionDigits: 7 });
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
function periodLabel(secs) {
  secs = Number(secs);
  if (secs % 604800 === 0) return `${secs / 604800} week(s)`;
  if (secs % 86400 === 0) return `${secs / 86400} day(s)`;
  if (secs % 3600 === 0) return `${secs / 3600} hour(s)`;
  return `${secs} second(s)`;
}

async function refreshSchedules() {
  const box = $("schedules");
  try {
    const next = Number(await read("next_id", []));
    if (next === 0) { box.innerHTML = '<p class="muted">No schedules yet — create the first one above.</p>'; return; }
    const cards = [];
    for (let id = next - 1; id >= 0; id--) {
      const s = await read("get_schedule", [u64(id)]);
      const claimable = await read("claimable", [u64(id)]);
      const mine = s.sender === sender.publicKey();
      const forFamily = s.recipient === family.publicKey();
      const released = Math.min(
        Number(s.periods),
        Math.floor((Date.now() / 1000 - Number(s.start_time)) / Number(s.period_secs)) + 1,
      );
      const pct = s.periods ? Math.round((Math.max(released, 0) / Number(s.periods)) * 100) : 0;
      const status = s.cancelled ? "cancelled" : released >= Number(s.periods) ? "fully released" : "releasing";
      cards.push(`
        <div class="sched">
          <div class="head"><b>#${id} — ${fmtXlm(s.amount_per_period)} XLM every ${periodLabel(s.period_secs)} × ${s.periods}</b>
          <span class="pill ${status === "releasing" ? "live" : "done"}">${status}</span></div>
          <div class="bar"><i style="width:${pct}%"></i></div>
          <div class="muted">${short(s.sender)} → ${short(s.recipient)}${mine ? " (your demo schedule)" : ""}
          · claimed ${s.claimed_periods}/${s.periods} periods
          · <b style="color:var(--accent2)">${fmtXlm(claimable)} XLM claimable now</b></div>
          ${forFamily && BigInt(claimable) > 0n ? `<button class="small claim" data-claim="${id}">🏠 Family: claim ${fmtXlm(claimable)} XLM</button>` : ""}
          ${mine && !s.cancelled && released < Number(s.periods) ? `<button class="small ghost" data-cancel="${id}">Cancel &amp; refund unreleased</button>` : ""}
        </div>`);
    }
    box.innerHTML = cards.join("");
    box.querySelectorAll("[data-claim]").forEach((b) => b.onclick = () => act(b, async () => {
      const r = await submit(family, invoke("claim", [u64(b.dataset.claim)]));
      log(`Family claimed ${fmtXlm(r.value)} XLM from schedule #${b.dataset.claim}.`, r.hash);
    }));
    box.querySelectorAll("[data-cancel]").forEach((b) => b.onclick = () => act(b, async () => {
      const r = await submit(sender, invoke("cancel", [u64(b.dataset.cancel)]));
      log(`Schedule #${b.dataset.cancel} cancelled, ${fmtXlm(r.value)} XLM refunded to sender. Released tranches stay claimable.`, r.hash);
    }));
  } catch (e) {
    box.innerHTML = `<p class="muted">Could not load schedules (${e.message}). Fund the demo wallets, then Refresh.</p>`;
  }
}

async function act(btn, fn) {
  btn.disabled = true;
  try { await fn(); await refreshBalances(); await refreshSchedules(); }
  catch (e) { log(`⚠️ ${e.message}`); }
  finally { btn.disabled = false; }
}

function updateTotal() {
  const a = Number($("amount").value), p = Number($("periods").value);
  $("totalLine").textContent = a > 0 && p > 0
    ? `Total locked upfront: ${(a * p).toLocaleString()} XLM — released ${a} XLM per period to the family wallet.`
    : "";
}
["amount", "periods"].forEach((id) => $(id).addEventListener("input", updateTotal));
updateTotal();

$("fundBtn").onclick = (e) => act(e.target, async () => {
  await fund(sender, "sender"); await fund(family, "family");
  log("Demo wallets funded with testnet XLM.");
});
$("resetBtn").onclick = () => {
  localStorage.removeItem("kiriman-sender"); localStorage.removeItem("kiriman-family");
  sender = loadWallet("sender"); family = loadWallet("family");
  log("New demo wallets created. Fund them to continue.");
  refreshBalances();
};
$("refreshBtn").onclick = (e) => act(e.target, async () => { await refreshBalances(); await refreshSchedules(); });
$("createBtn").onclick = (e) => act(e.target, async () => {
  await fund(sender, "sender"); await fund(family, "family");
  const amount = BigInt(Math.round(Number($("amount").value) * 1e7));
  const period = Number($("period").value);
  const periods = Number($("periods").value);
  if (amount <= 0n || periods < 1) throw new Error("Enter a positive amount and at least 1 period.");
  log(`Locking ${fmtXlm(amount * BigInt(periods))} XLM in the vault…`);
  const r = await submit(sender, invoke("create", [
    addr(sender.publicKey()), addr(family.publicKey()), addr(XLM_SAC),
    i128(amount), u64(period), u32(periods), u64(0),
  ]));
  log(`Schedule #${r.value} created — first tranche is claimable now.`, r.hash);
});

(async () => {
  const { s } = await refreshBalances();
  if (s === null) log("Demo wallets are new — tap “Fund demo wallets”, then create a schedule.");
  await refreshSchedules();
  setInterval(refreshSchedules, 30000);
})();
