"use client";

// The pre-confirmation pool and the bonded signers behind it: who they are, what each has at stake,
// which rollups they vouch for and on what rule, every exit they vouched for, and how anyone joins.
import { useQuery } from "@tanstack/react-query";
import { keccak256, toHex, type Abi, type Address } from "viem";
import preconfAbiJson from "@wicketgate/core/abi/PreconfPool.json";
import boardAbiJson from "@wicketgate/core/abi/SignerBoard.json";
import dep from "../../../../deployments/preconf.json";
import { client } from "../lib/chain";
import { PRECONF, REPO_URL } from "../lib/config";
import { qorFromWei } from "../lib/format";
import { useAllRollups, usePreconfs } from "../lib/queries";
import { preconfStatus } from "../lib/wallet/actions";
import { PreconfTable } from "../components/Preconf";
import { ErrorBox, Hash, Loading, More, Pill, Stat } from "../components/ui";

const POOL = dep.pool as Address, BOARD = (dep as any).signerBoard as Address | undefined;
const poolAbi = preconfAbiJson as Abi, boardAbi = boardAbiJson as Abi;
const read = <T,>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) => client.readContract({ address, abi, functionName, args }) as Promise<T>;

async function loadSigners() {
  const known = new Map<string, { evm: Address; endpoint?: string }>();
  for (const s of dep.signers as { evm: string }[]) known.set(s.evm.toLowerCase(), { evm: s.evm as Address });
  if (BOARD) {
    const [who, endpoint] = await read<[Address[], string[], bigint[]]>(BOARD, boardAbi, "list");
    who.forEach((w, i) => known.set(w.toLowerCase(), { evm: w, endpoint: endpoint[i] || undefined }));
  }
  const rows = await Promise.all([...known.values()].map(async (s) => {
    const [bond, locked, unbondAt] = await read<[bigint, bigint, bigint]>(POOL, poolAbi, "signers", [s.evm]);
    return { ...s, bond, locked, leaving: unbondAt > 0n };
  }));
  const [liquidity, feeBps, max] = await Promise.all([read<bigint>(POOL, poolAbi, "liquidity"), read<number>(POOL, poolAbi, "feeBps"), read<bigint>(POOL, poolAbi, "maxPayoutWei")]);
  return { rows: rows.sort((a, b) => (b.bond > a.bond ? 1 : -1)), liquidity, feeBps: Number(feeBps), max };
}

export function Preconfirmers() {
  const q = useQuery({ queryKey: ["preconf-signers"], queryFn: loadSigners, refetchInterval: 60_000 });
  const pre = usePreconfs();
  const status = useQuery({ queryKey: ["preconf-status"], queryFn: () => preconfStatus(), refetchInterval: 120_000 });
  const all = useAllRollups();
  const rollupOf = (key: string) => all.rollups.find((r) => keccak256(toHex(r.rollupId)).toLowerCase() === key.toLowerCase())?.rollupId;
  const exits = pre.exits;
  const paidWei = exits.reduce((s, x) => s + x.paidWei, 0n);
  const settled = exits.filter((x) => x.status === "settled").length;
  const defaulted = exits.filter((x) => x.status === "defaulted").length;
  // without the published status, fall back to the rollups this deployment lists
  const vouched = status.data?.rollups
    ? Object.entries(status.data.rollups).filter(([, r]) => r.ready).map(([rollupId, r]) => ({ rollupId, ...r }))
    : status.isFetched ? PRECONF.rollups.map((rollupId) => ({ rollupId, ready: true, reason: "", ours: true })) : [];

  return (
    <>
      <div className="page-head">
        <h1>Pre-confirmers</h1>
        <p>Paid before the batch exists: two bonded signers vouch for a withdrawal the moment it is posted, and their bonds cover it if they are wrong.</p>
        <More>
          <p>A based rollup&apos;s inbox fixes what each entry does as soon as its block is final, so a pre-confirmer can replay the inbox, see that
          entry N withdraws X to the pool&apos;s exit address, and sign that with its ML-DSA-87 key. <code>PreconfPool</code> pays once two different bonded
          signers have signed, checking both signatures on chain with <code>pqcVerify</code>, and locks half the payout from each bond. When the batch
          finalises the pool is repaid; if the withdrawal never arrives, the two bonds repay it. The pool&apos;s liquidity is never what is at risk.</p>
        </More>
      </div>

      {q.error ? <ErrorBox error={q.error} /> : !q.data ? <Loading lines={2} /> : (
        <div className="grid stats">
          <Stat label="Pool liquidity" value={qorFromWei(q.data.liquidity, 2)} unit="QOR" sub={`fee ${q.data.feeBps / 100}% · at most ${qorFromWei(q.data.max, 0)} QOR per exit`} />
          <Stat label="Exits pre-confirmed" value={pre.loading ? "…" : exits.length} sub={`${qorFromWei(paidWei, 2)} QOR paid before any batch`} />
          <Stat label="Repaid by the chain" value={pre.loading ? "…" : settled} sub={defaulted ? `${defaulted} covered by the signers' bonds` : "none ever needed the bonds"} />
          <Stat label="Bonded signers" value={q.data.rows.filter((r) => r.bond > 0n).length} sub={`${qorFromWei(q.data.rows.reduce((s, r) => s + r.bond, 0n), 0)} QOR bonded in all`} />
        </div>
      )}

      <div className="section">
        <div className="section-head"><h2>The signers</h2><p>Anyone with a proven ML-DSA-87 key can bond and join</p></div>
        {!q.data ? <Loading lines={3} /> : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Signer</th><th className="num">Bond</th><th className="num">Locked now</th><th>Reachable at</th><th>State</th></tr></thead>
              <tbody>
                {q.data.rows.map((s) => (
                  <tr key={s.evm}>
                    <td className="card-title"><Hash value={s.evm} /></td>
                    <td className="num">{qorFromWei(s.bond, 2)} QOR</td>
                    <td className="num">{qorFromWei(s.locked, 2)} QOR</td>
                    <td>{s.endpoint ? <span className="mono small">{s.endpoint}</span> : <span className="muted small">team signer, asked directly</span>}</td>
                    <td>{s.bond === 0n ? <Pill tone="muted">not bonded</Pill> : s.leaving ? <Pill tone="warn">leaving</Pill> : <Pill tone="ok">bonded</Pill>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="section">
        <div className="section-head"><h2>Which rollups they vouch for</h2><p>Found by themselves, like the watchers</p></div>
        <div className="card">
          {vouched.length > 0 ? (
            <p style={{ marginTop: 0 }}>Right now: {vouched.map((r) => <span key={r.rollupId} className="mono" style={{ marginRight: 10 }}>{r.rollupId}{r.ours ? " (we batch it)" : ""}</span>)}</p>
          ) : null}
          <p className="small muted" style={{ margin: 0 }}>A signer vouches only where a batch will come: a rollup we batch ourselves, or one that is visibly live (a batch in the last 30 minutes and
          at least six in the last day), with a challenge window that finalises well before the four-hour deadline, and at most 4 QOR outstanding on a rollup we do not batch.</p>
        </div>
      </div>

      <div className="section">
        <div className="section-head"><h2>Every pre-confirmed exit</h2><p>Newest first</p></div>
        {pre.error ? <ErrorBox error={pre.error} /> : pre.loading ? <Loading lines={3} /> : exits.length ? <PreconfTable exits={exits.slice(0, 25)} rollupOf={rollupOf} /> : <div className="card empty">None yet.</div>}
      </div>

      <div className="section">
        <div className="section-head"><h2>Join as a pre-confirmer</h2><p>One command, then run the signer</p></div>
        <div className="card">
          <p style={{ marginTop: 0 }}>With a fresh testnet key in <code>~/.wicketgate/keys.env</code> and some test QOR, from a clone of the <a className="text-link" href={REPO_URL}>repository</a>:</p>
          <pre className="mono small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{`cd packages/scripts
npx tsx src/preconf-join.ts <NAME> <bond QOR> https://your-signer.example
npx tsx src/preconf-signer.ts --as <NAME> --port 8791 --host 0.0.0.0`}</pre>
          <p className="small muted" style={{ marginBottom: 0 }}>The first command registers your ML-DSA-87 key with proof of possession, bonds in the pool and publishes your endpoint on
          SignerBoard{BOARD ? <> (<Hash value={BOARD} />)</> : null}; operators then ask every bonded signer and take the first two that vouch. Your bond is locked half a payout at a time
          and freed when the batch settles; it pays only if you vouch for a withdrawal that never arrives.</p>
        </div>
      </div>
    </>
  );
}
