// Deploy Kiriman to Stellar testnet + run a live end-to-end demo.
// Testnet only. Uses a fresh keypair funded by friendbot; the secret is
// saved to scripts/.testnet-key.json (mode 600) so reruns reuse it.
import { readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import {
  Keypair, Networks, TransactionBuilder, Operation, Address,
  rpc, xdr, nativeToScVal, scValToNative, BASE_FEE,
} from "@stellar/stellar-sdk";

const RPC_URL = "https://soroban-testnet.stellar.org";
const server = new rpc.Server(RPC_URL);
const KEY_PATH = new URL("./.testnet-key.json", import.meta.url).pathname;

async function loadOrCreateKeypair() {
  if (existsSync(KEY_PATH)) {
    const { secret } = JSON.parse(readFileSync(KEY_PATH, "utf8"));
    return Keypair.fromSecret(secret);
  }
  const kp = Keypair.random();
  writeFileSync(KEY_PATH, JSON.stringify({ secret: kp.secret(), public: kp.publicKey() }));
  chmodSync(KEY_PATH, 0o600);
  const res = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!res.ok) throw new Error(`friendbot failed: ${res.status}`);
  console.log("funded", kp.publicKey());
  return kp;
}

async function submit(kp, op) {
  const account = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE, networkPassphrase: Networks.TESTNET,
  }).addOperation(op).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`sim: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(JSON.stringify(sent.errorResult));
  let got = await server.getTransaction(sent.hash);
  while (got.status === "NOT_FOUND") {
    await new Promise((r) => setTimeout(r, 2000));
    got = await server.getTransaction(sent.hash);
  }
  if (got.status !== "SUCCESS") throw new Error(`tx ${sent.hash}: ${got.status}`);
  return { hash: sent.hash, returnValue: got.returnValue };
}

async function main() {
  const kp = await loadOrCreateKeypair();
  console.log("deployer", kp.publicKey());

  const wasm = readFileSync(new URL(
    "../target/wasm32v1-none/release/kiriman.wasm", import.meta.url));
  const upload = await submit(kp, Operation.uploadContractWasm({ wasm }));
  const wasmHash = scValToNative(upload.returnValue);
  console.log("wasm hash", wasmHash.toString("hex"), "tx", upload.hash);

  const create = await submit(kp, Operation.createCustomContract({
    address: new Address(kp.publicKey()),
    wasmHash,
    salt: Buffer.alloc(32, 7),
  }));
  const contractId = Address.fromScVal(create.returnValue).toString();
  console.log("contract", contractId, "tx", create.hash);

  // Native XLM SAC on testnet.
  const xlm = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
  const recipient = Keypair.random();
  await fetch(`https://friendbot.stellar.org/?addr=${recipient.publicKey()}`);
  console.log("recipient", recipient.publicKey());

  const invoke = (fn, args) => Operation.invokeContractFunction({
    contract: contractId, function: fn, args,
  });
  const addr = (a) => new Address(a).toScVal();
  const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
  const u64 = (n) => nativeToScVal(BigInt(n), { type: "u64" });
  const u32 = (n) => nativeToScVal(n, { type: "u32" });

  // 1 XLM/week x 4 weeks, period shortened to 60s for the demo.
  const created = await submit(kp, invoke("create", [
    addr(kp.publicKey()), addr(recipient.publicKey()), addr(xlm),
    i128(10_000_000), u64(60), u32(4), u64(0),
  ]));
  const id = scValToNative(created.returnValue);
  console.log("schedule id", id.toString(), "tx", created.hash);

  const claimable = await submit(kp, invoke("claimable", [u64(id)]));
  console.log("claimable now (stroops)", scValToNative(claimable.returnValue).toString());

  const claimed = await submit(recipient, invoke("claim", [u64(id)]));
  console.log("claimed (stroops)", scValToNative(claimed.returnValue).toString(),
    "tx", claimed.hash);

  const cancelled = await submit(kp, invoke("cancel", [u64(id)]));
  console.log("cancel refund (stroops)",
    scValToNative(cancelled.returnValue).toString(), "tx", cancelled.hash);

  writeFileSync(new URL("./deployment.json", import.meta.url),
    JSON.stringify({ contractId, deployer: kp.publicKey(),
      recipient: recipient.publicKey(), scheduleId: id.toString(),
      network: "testnet", deployedAt: new Date().toISOString() }, null, 2));
  console.log("done. explorer: https://stellar.expert/explorer/testnet/contract/" + contractId);
}

main().catch((e) => { console.error(e); process.exit(1); });
