"use client";

// The AI liquidity agent: an AgentVault whose agent moves liquidity between Wicketgate's main pool and
// the lanes, every move signed with the agent's ML-DSA-87 key and checked on chain, inside limits the
// owner set (a cap per pool, a pause). Read live from the vault and its Allocated / Released events.
import { Paged } from "../components/Paged";
import { useQuery } from "@tanstack/react-query";
import { parseAbiItem, type Abi, type Address } from "viem";
import vaultAbiJson from "@wicketgate/core/abi/AgentVault.json";
import dep from "../../../../deployments/agentvault.json";
import laneIndex from "../../../../deployments/lanes/index.json";
import { client } from "../lib/chain";
import { CONTRACTS, REPO_URL } from "../lib/config";
import { ago, qorFromWei } from "../lib/format";
import { ErrorBox, Hash, Loading, More, Pill, Stat } from "../components/ui";

const VAULT = dep.vault as Address, abi = vaultAbiJson as Abi;
const read = <T,>(functionName: string, args: unknown[] = []) => client.readContract({ address: VAULT, abi, functionName, args }) as Promise<T>;
const labelOf = (pool: string) => pool.toLowerCase() === CONTRACTS.pool.toLowerCase() ? "Main pool" : `Lane for ${(laneIndex.lanes as { rollupId: string; pool: string }[]).find((l) => l.pool.toLowerCase() === pool.toLowerCase())?.rollupId ?? pool.slice(0, 10)}`;
const ALLOCATED = parseAbiItem("event Allocated(address indexed pool, uint256 amountWei, uint256 sharesMinted, uint256 nonce)");
const RELEASED = parseAbiItem("event Released(address indexed pool, uint256 shareAmount, uint256 amountWei, uint256 nonce)");

async function load() {
  const [total, cap, paused, agent, owner, nonce, idle, n] = await Promise.all([
    read<bigint>("totalValueWei"), read<number>("maxPerPoolBps"), read<boolean>("agentPaused"), read<Address>("agent"), read<Address>("owner"),
    read<bigint>("agentNonce"), client.getBalance({ address: VAULT }), read<bigint>("poolCount"),
  ]);
  const pools = await Promise.all(Array.from({ length: Number(n) }, (_, i) => read<Address>("pools", [BigInt(i)])));
  const positions = await Promise.all(pools.map(async (p) => ({ pool: p, wei: await read<bigint>("positionWei", [p]) })));
  return { total, cap: Number(cap), paused, agent, owner, nonce, idle, positions };
}

/** The vault's moves, from its events: slower (many log windows), so the page shows the vault first. */
async function loadMoves() {
  // the vault's moves, read in 10,000-block windows (the node refuses wider ranges)
  const head = await client.getBlockNumber();
  const ranges: [bigint, bigint][] = [];
  for (let f = BigInt(dep.deployBlock); f <= head; f += 10_000n) ranges.push([f, f + 9_999n < head ? f + 9_999n : head]);
  const moves: { kind: "in" | "out"; pool: Address; wei: bigint; nonce: bigint; block: bigint; tx: string }[] = [];
  for (let i = 0; i < ranges.length; i += 6) {
    const got = await Promise.all(ranges.slice(i, i + 6).map(([fromBlock, toBlock]) => client.getLogs({ address: VAULT, events: [ALLOCATED, RELEASED], fromBlock, toBlock }).catch(() => [])));
    for (const l of got.flat() as any[]) moves.push({ kind: l.eventName === "Allocated" ? "in" : "out", pool: l.args.pool, wei: l.args.amountWei, nonce: l.args.nonce, block: l.blockNumber, tx: l.transactionHash });
  }
  moves.sort((a, b) => Number(b.block - a.block));
  const lastBlock = moves[0] ? await client.getBlock({ blockNumber: moves[0].block }) : undefined;
  return { moves, lastTime: lastBlock ? Number(lastBlock.timestamp) : undefined };
}

export function Agent() {
  const q = useQuery({ queryKey: ["agent-vault"], queryFn: load, refetchInterval: 120_000 });
  const mq = useQuery({ queryKey: ["agent-moves"], queryFn: loadMoves, refetchInterval: 120_000 });
  const d = q.data;
  const mv = mq.data;
  return (
    <>
      <div className="page-head">
        <h1>AI liquidity agent</h1>
        <p>An agent moves the vault&apos;s liquidity to where exits need it. Every move is signed with its ML-DSA-87 key and checked on chain, inside the owner&apos;s limits.</p>
        <More>
          <p>The agent scores the main pool and each lane by fee yield and risk every 30 minutes and moves liquidity between them. It cannot take money out
          of the vault, cannot put more than {d ? d.cap / 100 : "…"}% into any one pool, and stops when the owner pauses it. Each move carries the agent&apos;s
          ML-DSA-87 signature, which the vault checks with <code>pqcVerify</code>; a stolen classical key moves nothing. Its reasoning is published by the
          same MCP server that gives any AI assistant Wicketgate&apos;s tools (<a className="text-link" href={`${REPO_URL}/blob/main/docs/AGENT.md`}>docs/AGENT.md</a>).</p>
        </More>
      </div>
      {q.error ? <ErrorBox error={q.error} /> : !d ? <Loading lines={3} /> : (
        <>
          <div className="grid stats">
            <Stat label="Vault value" value={qorFromWei(d.total, 2)} unit="QOR" sub={<Hash value={VAULT} />} />
            <Stat label="Moves made" value={Number(d.nonce)} sub={!mv ? "…" : mv.lastTime ? `last one ${ago(mv.lastTime * 1000)}` : "none yet"} />
            <Stat label="Cap per pool" value={`${d.cap / 100}%`} sub="set by the owner" />
            <Stat label="State" value={d.paused ? "paused" : "active"} sub={<>agent <Hash value={d.agent} /></>} />
          </div>
          <div className="section">
            <div className="section-head"><h2>Where the liquidity is now</h2><p>{qorFromWei(d.idle, 2)} QOR idle in the vault</p></div>
            <div className="table-wrap">
              <table>
                <thead><tr><th>Pool</th><th className="num">Position</th><th className="num">Share of the vault</th></tr></thead>
                <tbody>
                  {d.positions.map((p) => (
                    <tr key={p.pool}><td className="card-title">{labelOf(p.pool)} <Hash value={p.pool} /></td><td className="num">{qorFromWei(p.wei, 2)} QOR</td><td className="num">{d.total ? ((Number(p.wei) / Number(d.total)) * 100).toFixed(1) : "0"}%</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          <div className="section">
            <div className="section-head"><h2>Every move</h2><p>Signed by the agent, checked by the vault</p></div>
            {mq.error ? <ErrorBox error={mq.error} /> : !mv ? <Loading lines={3} /> : mv.moves.length ? (
              <Paged items={mv.moves} label="moves" initial={20}>{(page) => (
                <div className="table-wrap">
                <table>
                  <thead><tr><th>Move</th><th>Pool</th><th className="num">Amount</th><th className="num">Signed move no.</th><th>Transaction</th></tr></thead>
                  <tbody>
                    {page.map((m) => (
                      <tr key={m.tx + m.nonce}>
                        <td>{m.kind === "in" ? <Pill tone="ok">put in</Pill> : <Pill tone="muted">taken out</Pill>}</td>
                        <td>{labelOf(m.pool)}</td>
                        <td className="num">{qorFromWei(m.wei, 2)} QOR</td>
                        <td className="num">{m.nonce.toString()}</td>
                        <td><Hash value={m.tx} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              )}</Paged>
            ) : <div className="card empty">No moves yet.</div>}
          </div>
        </>
      )}
    </>
  );
}
