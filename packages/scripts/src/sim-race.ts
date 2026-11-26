// Fraud-race test rig on a throwaway rollup, run only from fresh accounts that have never touched
// Wicketgate's contracts (their keys live in a separate file, ~/.wicketgate/sim-keys.env). It creates
// a qledger-v1 rollup, submits honest batches so every watcher has a tip, then one wrong batch, and
// reports the block times so the race can be measured from the chain: who challenged, how fast.
//   WICKETGATE_KEYS=~/.wicketgate/sim-keys.env npx tsx src/sim-race.ts launch <rollup-id>
//   ... honest <rollup-id>              one deposit or transfer, batched honestly
//   ... lie <rollup-id> [--withdrawals] one transfer, batched with a wrong state (or withdrawals) root
//   ... result <rollup-id> <batch>      who challenged that batch and how many seconds after it landed
import {
  RestClient, QledgerLedger, EMPTY_INBOX_ACC, executeQledger, fetchQledgerEntries, qledgerAccumulate, isValidRollupId,
  planQledgerBatch, submitBatchMsg, bondRollupSubmitterMsg, postRollupDataMsg, signQledgerTx, encodeQledgerTx,
  createRollupMsg, depositToRollupMsg, bytesToHex,
} from "@qorechain/rdk";
import { keccak256, toHex, hexToBytes } from "viem";
import { account, ledgerKey, NET, KEYS_FILE } from "@wicketgate/core/env";
import { sendNative, explorerTx, balanceUqor, qor, restGet, pqcStatus, registerPqc } from "@wicketgate/core/chain";
import { robustRest } from "@wicketgate/core/robust-rest";
import { politeFetch } from "@wicketgate/core/polite";

const [cmd, ID, arg3] = process.argv.slice(2);
const STAKE = 10_000_000_000n; // the chain's min_stake_for_rollup
const BOND = 1_000_000_000n; // min_submitter_bond
const LAYER = 1_000_000_000n; // charged at creation for the layer registration
const rest = robustRest(new RestClient(NET.rest, { fetch: politeFetch as any }));
const env = { chainId: NET.chainId, rollupId: ID };

if (!/sim-keys/.test(KEYS_FILE)) throw new Error(`refusing to run with ${KEYS_FILE}: set WICKETGATE_KEYS to the sim key file`);
if (!ID || !isValidRollupId(ID)) throw new Error("give a valid rollup id");

async function op() {
  return account("SIM_OP");
}

async function ledgerNow() {
  const ledger = new QledgerLedger();
  let acc: Uint8Array | string = EMPTY_INBOX_ACC;
  let next = 0;
  for (let i = 0; ; i++) {
    let b; try { b = await rest.getBatch(ID, i); } catch { break; }
    next = i + 1;
    if (b.status === "rejected") continue;
    const e = await fetchQledgerEntries(rest, { ...env, from: b.inboxStart, to: b.inboxEnd, accFrom: acc });
    executeQledger(env, ledger, e);
    acc = qledgerAccumulate({ ...env, from: b.inboxStart, accFrom: acc, entries: e });
  }
  return { ledger, next };
}

async function txTime(hash: string) {
  for (let t = 0; t < 20; t++) {
    const { status, body } = await restGet<any>(`/cosmos/tx/v1beta1/txs/${hash}`);
    if (status === 200 && body?.tx_response) return { height: Number(body.tx_response.height), time: body.tx_response.timestamp as string };
    await new Promise((r) => setTimeout(r, 1500));
  }
  return undefined;
}

/** Post one ledger transaction (a transfer to itself; deterministic whether or not it has funds). */
async function postOne(A: Awaited<ReturnType<typeof op>>, ledger: QledgerLedger) {
  const lk = await ledgerKey("SIM_OP");
  const nonce = BigInt(ledger.accounts().find((a: any) => bytesToHex(a.id) === bytesToHex(lk.accountId))?.nonce ?? 0);
  const tx = signQledgerTx({ chainId: NET.chainId, rollupId: ID, secretKey: lk.secretKey, publicKey: lk.publicKey, nonce, amount: 1_000n, to: lk.accountId });
  const p = await sendNative(A, [postRollupDataMsg({ poster: A.cosmos, rollupId: ID, data: encodeQledgerTx(tx) })], { gas: 700_000 });
  console.log(`posted a ledger transfer: ${explorerTx(p.transactionHash)}`);
}

async function main() {
  const A = await op();
  if (cmd === "launch") {
    const exists = await rest.getRollup(ID).then(() => true, () => false);
    // creating takes the stake plus 1,000 QOR for the rollup's layer registration (the "nft" profile adds one)
    const need = (exists ? 0n : STAKE + LAYER) + BOND + 8_000_000n; // and fees and a 5 QOR ledger deposit
    const have = await balanceUqor(A.cosmos);
    console.log(`SIM_OP ${A.cosmos} holds ${qor(have)}`);
    if (have < need) throw new Error(`needs about ${qor(need)}`);
    // the chain accepts native transactions only from accounts with a registered post-quantum key
    const st: any = await pqcStatus(A.cosmos).catch(() => undefined);
    if (!st?.registered) {
      const r = await registerPqc(A);
      console.log(`registered SIM_OP's ML-DSA-87 key: ${explorerTx((r as any).transactionHash ?? (r as any).txhash ?? "")}`);
    }
    if (!exists) {
      const r = await sendNative(A, [createRollupMsg({ creator: A.cosmos, rollupId: ID, profile: "nft", vmType: "cosmwasm", stakeAmount: STAKE.toString(), sequencing: "based", executionVm: "qledger-v1" } as any)], { gas: 1_500_000 });
      console.log(`rollup ${ID} created: ${explorerTx(r.transactionHash)}`);
    }
    const r2 = await sendNative(A, [bondRollupSubmitterMsg({ submitter: A.cosmos, rollupId: ID, amount: BOND.toString() })], { gas: 500_000 });
    console.log(`SIM_OP bonded ${qor(BOND)} as submitter: ${explorerTx(r2.transactionHash)}`);
    // fund its ledger account so the transfers do something
    const lk = await ledgerKey("SIM_OP");
    const d = await sendNative(A, [depositToRollupMsg({ depositor: A.cosmos, rollupId: ID, account: lk.accountId, amount: 5_000_000n })], { gas: 600_000 });
    console.log(`deposited 5 QOR to its ledger account: ${explorerTx(d.transactionHash)}`);
    return;
  }
  if (cmd === "honest" || cmd === "lie") {
    let { ledger } = await ledgerNow();
    await postOne(A, ledger);
    await new Promise((r) => setTimeout(r, 6000)); // let the post be included
    ({ ledger } = await ledgerNow());
    const plan = await planQledgerBatch(rest, { chainId: NET.chainId, rollupId: ID, submitter: A.cosmos, ledger });
    let input: any = { ...plan.input, sequencer: A.cosmos };
    if (cmd === "lie") {
      if (arg3 === "--withdrawals") {
        input = { ...input, withdrawalsRoot: hexToBytes(keccak256(toHex(`a withdrawal that never happened, ${ID} batch ${plan.input.batchIndex}`))) };
        console.log(`batch ${plan.input.batchIndex}: honest state root kept, withdrawals root FABRICATED`);
      } else {
        const bad = Uint8Array.from(plan.input.stateRoot); bad[31] ^= 0x01;
        input = { ...input, stateRoot: bad };
        console.log(`batch ${plan.input.batchIndex}: state root ${bytesToHex(plan.input.stateRoot)} -> ${bytesToHex(bad)} (last byte flipped)`);
      }
    }
    const r = await sendNative(A, [submitBatchMsg(input)], { gas: 2_000_000 });
    const t = await txTime(r.transactionHash);
    console.log(`${cmd === "lie" ? "WRONG" : "honest"} batch ${plan.input.batchIndex} submitted at height ${t?.height} (${t?.time}): ${explorerTx(r.transactionHash)}`);
    return;
  }
  if (cmd === "result") {
    const index = Number(arg3);
    const sub = (await rest.searchTxs(`batch_submitted.rollup_id='${ID}' AND batch_submitted.batch_index=${index}`)) as any[];
    const up = (await rest.searchTxs(`rdk_fraud_upheld.rollup_id='${ID}'`)) as any[];
    const s = sub[sub.length - 1];
    for (const tx of up) for (const ev of tx.events ?? []) {
      if (ev.type !== "rdk_fraud_upheld") continue;
      const a = Object.fromEntries((ev.attributes ?? []).map((x: any) => [x.key, x.value]));
      if (Number(a.batch_index) !== index || Number(tx.height) < Number(s.height)) continue; // an index is reused after a rejection
      const dt = (Date.parse(tx.timestamp) - Date.parse(s.timestamp)) / 1000;
      console.log(`batch ${index}: submitted at ${s.height} (${s.timestamp}); fraud upheld at ${tx.height} (${tx.timestamp}), ${Number(tx.height) - Number(s.height)} blocks / ${dt} s later, challenger ${a.challenger}, tx ${tx.txhash}`);
    }
    // every challenge attempt, including the losers
    const all = (await rest.searchTxs(`message.action='/qorechain.rdk.v1.MsgChallengeBatch'`).catch(() => [])) as any[];
    for (const tx of all) {
      const body = tx?.tx?.body?.messages ?? [];
      if (!body.some((m: any) => m.rollup_id === ID && Number(m.batch_index) === index) || Number(tx.height) < Number(s.height)) continue;
      console.log(`  challenge tx ${tx.txhash} at ${tx.height} code ${tx.code} from ${body[0]?.challenger}`);
    }
    return;
  }
  throw new Error("command: launch | honest | lie | result");
}
main().catch((e) => { console.error(e?.shortMessage ?? e?.message ?? e); process.exitCode = 1; });
