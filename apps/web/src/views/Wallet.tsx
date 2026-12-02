"use client";

import { GetPaid, PayRequestBanner } from "../components/GetPaid";
import { Paged } from "../components/Paged";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import laneIndex from "../../../../deployments/lanes/index.json";
import { fetchQorexLanePools } from "../lib/lanes";
import { useQuery } from "@tanstack/react-query";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import { useAccount } from "wagmi";
import { bech32ToHex } from "@qorechain/rdk";
import type { Address } from "viem";
import { feedAccount, type RollupFeed } from "../lib/feed";
import { useAllRollups, useLanes, useRollup } from "../lib/queries";
import { heldInTab, holdInTab, releaseTab } from "../lib/wallet/session";
import { ago, dateTime, qorFromUqor, qorFromWei } from "../lib/format";
import { isPreconfPool, NET } from "../lib/config";
import { balanceUqor, DEPOSIT_FEE_UQOR, depositKey, depositThroughKey, qorexCannotShowDeposit } from "../lib/wallet/deposit";
import { preconfStatus } from "../lib/wallet/actions";
import { ProvideLiquidity } from "../components/ProvideLiquidity";
import {
  connectNative,
  deposit,
  routeExit,
  forwardOverIbc,
  swapRoutes,
  swapPaidExit,
  parsePayLink,
  payQorexRequest,
  IBC_DESTINATIONS,
  type IbcDestination,
  exitStatus,
  EXIT_OPERATOR_KEY,
  type RouteOption,
  MIN_DEPOSIT_UQOR,
  newExitAddress,
  parseQor,
  qorexDownloadUrls,
  quoteExit,
  relay,
  relayStatus,
  requestExit,
  signTransfer,
  signWithdrawal,
} from "../lib/wallet/actions";
import {
  createAccount,
  downloadBackup,
  listRecords,
  MIN_PASSPHRASE,
  parseBackup,
  saveRecord,
  unlock,
  type Activity,
  type ExitRecord,
  type Unlocked,
  type VaultRecord,
} from "../lib/wallet/vault";
import { Hash, Loading, Pill, More } from "../components/ui";

const DEFAULT_ROLLUP = "wicketgate-pay";
/** QoreX's own refusals, put into words a first-time visitor can act on. */
function plainQorexError(m: string): string {
  if (/does not match the active network qorechain-vladi/.test(m))
    return "QoreX is on mainnet. Wicketgate runs on testnet: in QoreX, tap the version number at the bottom seven times to turn on Developer mode, choose Switch to testnet (diana), then try again.";
  if (/cannot show what \/qorechain\.rdk\.v1\.MsgDepositToRollup does/.test(m))
    return "This QoreX version cannot sign rollup deposits itself; the wallet deposits through your account's deposit key instead.";
  if (/status on response: 429|HTTP 429|Too Many Requests/i.test(m))
    return "QoreChain's public node is rate-limiting requests right now, so QoreX could not send the transaction. Nothing was sent; try again in a minute.";
  return m;
}
const errText = (e: unknown) => plainQorexError(e instanceof Error ? e.message : String(e));

export function Wallet() {
  const { address: evm, isConnected } = useAccount();
  const [native, setNative] = useState<string>();
  const [nativeError, setNativeError] = useState<string>();
  // Instant exits pay the user's own QoreX account, read as an EVM address (same 20 bytes, same balance),
  // so the money shows in QoreX and the moves after it (IBC, swap, pay a request) spend it. The EVM
  // address QoreX gives a site is a separate account, used only until the native address is known.
  const payTo: Address | undefined = native ? (`0x${bech32ToHex(native).replace(/^0x/, "")}` as Address) : evm;
  const [hasQorex, setHasQorex] = useState<boolean>();

  const [records, setRecords] = useState<VaultRecord[]>();
  const [storageError, setStorageError] = useState<string>();
  /** True while a refresh restores the unlocked account from this tab, so the passphrase form does not flash up. */
  const [restoring, setRestoring] = useState(false);
  const [record, setRecord] = useState<VaultRecord>();
  const [keys, setKeys] = useState<Unlocked>();
  const [backedUp, setBackedUp] = useState(false);

  const { rollups } = useAllRollups();
  const { laneOf } = useLanes();
  const [rollupId, setRollupId] = useState(DEFAULT_ROLLUP);
  // rollups a pool serves: lanes of the main pool, LaneHub lanes (v1 from the lane list, lanes opened from
  // QoreX read live from LaneHub v2), and every rollup the pre-confirmers vouch for now
  const preconfQ = useQuery({ queryKey: ["preconf-status"], queryFn: () => preconfStatus(), refetchInterval: 120_000 });
  const hubLanesQ = useQuery({ queryKey: ["qorex-lanes"], queryFn: fetchQorexLanePools, staleTime: 60_000 });
  const hubLaneRollups = new Set<string>([
    ...(laneIndex.lanes as { rollupId: string }[]).map((l) => l.rollupId),
    ...(hubLanesQ.data ?? []).map((l) => l.rollupId),
  ]);
  // a link to /wallet#earn (from "Your lanes" or a lane receipt): jump there once the section has rendered
  useEffect(() => {
    if (typeof window === "undefined" || window.location.hash !== "#earn") return;
    let tries = 0;
    const t = setInterval(() => {
      const el = document.getElementById("earn");
      if (el || ++tries > 40) { clearInterval(t); el?.scrollIntoView({ behavior: "smooth", block: "start" }); }
    }, 250);
    return () => clearInterval(t);
  }, []);
  const exitRollups = rollups
    .filter((r) => laneOf(r.rollupId)?.enabled || hubLaneRollups.has(r.rollupId) || !!preconfQ.data?.rollups?.[r.rollupId]?.ready)
    .map((r) => r.rollupId);
  const feed = rollups.find((r) => r.rollupId === rollupId);

  // QoreX injects window.qorex itself; a mobile in-app browser can do it after the page starts, so look again briefly.
  useEffect(() => {
    const check = () => setHasQorex(!!(window as any).qorex);
    check();
    const timers = [500, 1500, 3000].map((ms) => setTimeout(check, ms));
    return () => timers.forEach(clearTimeout);
  }, [isConnected]);

  useEffect(() => {
    listRecords()
      .then((rs) => {
        setRecords(rs);
        if (!rs.length) return;
        const latest = rs.sort((a, b) => b.createdAt - a.createdAt)[0];
        setRecord(latest);
        // still unlocked in this tab (a refresh): no passphrase needed
        setRestoring(true);
        heldInTab(latest.accountId).then((k) => k && setKeys((cur) => cur ?? k)).finally(() => setRestoring(false));
      })
      .catch((e) => setStorageError(errText(e)));
  }, []);

  // Native lane: the qor1 address that signs deposits. QoreX shares one site connection across lanes.
  useEffect(() => {
    if (!isConnected || native) return;
    connectNative().then(setNative, (e) => setNativeError(errText(e)));
  }, [isConnected, native]);

  // The record is also kept in a ref so a change is computed from the latest copy and written to
  // IndexedDB at once (exit salts must be stored before anything leaves the browser).
  const recordRef = useRef<VaultRecord | undefined>(undefined);
  useEffect(() => {
    recordRef.current = record;
  }, [record]);

  /** Applies a change to the stored record and keeps state in step. Resolves once it is saved. */
  const update = useCallback(async (fn: (r: VaultRecord) => VaultRecord) => {
    const cur = recordRef.current;
    if (!cur) return undefined;
    const next = fn(structuredClone(cur));
    recordRef.current = next;
    await saveRecord(next);
    setRecord(next);
    setBackedUp(false);
    return next;
  }, []);

  return (
    <>
      <div className="page-head">
        <h1>Wallet</h1>
        <p>Your QoreX wallet approves deposits. Everything else is signed right here in your browser, protected by a passphrase you choose.</p>
        <More>
          <p>Your QoreX wallet signs one thing: the deposit into a rollup. Transfers and withdrawals inside the rollup are signed by a rollup key made
          in this browser, and the instant exit is taken for you by Wicketgate&apos;s exit relay. Your recovery phrase is never asked for.</p>
        </More>
      </div>
      <PayRequestBanner native={native} />

      {/* eslint-disable-next-line @next/next/no-img-element */}
      <Section n={1} title={<>Connect <img src="/qorex.png" alt="" width={22} height={22} style={{ verticalAlign: "-4px", borderRadius: 6, margin: "0 2px" }} /> QoreX</>}>
        {hasQorex === false && !isConnected && (
          <div className="banner warn" style={{ marginBottom: 12 }}>
            <div>
              <strong>QoreX is not installed in this browser</strong>
              <span className="small">
                Install it for <a href={qorexDownloadUrls.chrome} target="_blank" rel="noreferrer">Chrome</a>,{" "}
                <a href={qorexDownloadUrls.firefox} target="_blank" rel="noreferrer">Firefox</a> or{" "}
                <a href={qorexDownloadUrls.safari} target="_blank" rel="noreferrer">Safari</a>, or open this page in the QoreX app&apos;s browser.{" "}
                No wallet? <Link href="/demo">Watch a live instant exit with no wallet →</Link>
              </span>
            </div>
          </div>
        )}
        <div className="row">
          <ConnectButton chainStatus="none" showBalance={false} />
        </div>
        {isConnected && (
          <dl className="kv small" style={{ marginTop: 12 }}>
            <dt>Your QoreX account</dt>
            <dd>{native ? <Hash value={native} full /> : nativeError ? <span style={{ color: "var(--bad)" }}>{nativeError}</span> : "…"} <span className="muted">(approves your deposits and receives your withdrawals)</span></dd>
          </dl>
        )}
      </Section>

      <Section n={2} title="Your account on the rollup">
        {storageError ? (
          <div className="error-box card">This browser refused local storage ({storageError}). A private window cannot keep a rollup account.</div>
        ) : records === undefined ? (
          <Loading lines={2} />
        ) : !record ? (
          <CreateOrRestore
            onReady={async (r, k) => {
              await saveRecord(r);
              setRecords((rs) => [...(rs ?? []).filter((x) => x.accountId !== r.accountId), r]);
              setRecord(r);
              setKeys(k);
              setBackedUp(false);
            }}
          />
        ) : !keys ? (
          restoring ? <p className="muted">Unlocking your account in this tab…</p> : <UnlockForm record={record} onUnlocked={setKeys} />
        ) : (
          <AccountCard record={record} keys={keys} backedUp={backedUp} onBackup={() => { downloadBackup(record); setBackedUp(true); }} onLock={() => { releaseTab(record.accountId); setKeys(undefined); }} />
        )}
      </Section>

      {record && keys && (
        <>
          <Section n={3} title="Balance">
            <div className="row" style={{ marginBottom: 12 }}>
              <label className="small muted" htmlFor="rollup">Rollup</label>
              <select id="rollup" className="input" style={{ flex: "0 1 260px" }} value={rollupId} onChange={(e) => setRollupId(e.target.value)}>
                {(exitRollups.length ? exitRollups : [DEFAULT_ROLLUP]).map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </div>
            <BalanceView record={record} feed={feed} rollupId={rollupId} />
            <FastFeed record={record} feed={feed} rollupId={rollupId} />
          </Section>

          <Section n={4} title="Move money">
            <Actions
              record={record}
              keys={keys}
              rollupId={rollupId}
              feed={feed}
              evm={payTo}
              native={native}
              update={update}
            />
          </Section>

          <Section n={5} id="earn" title="Earn fees: provide liquidity">
            <ProvideLiquidity keys={keys} native={native} />
          </Section>

          <Section n={6} title="Get paid with a link">
            <GetPaid native={native} />
          </Section>

          {record.exits.length > 0 && (
            <Section n={7} title="Instant exits">
              <div className="grid" style={{ gap: 12 }}>
<Paged items={[...record.exits].reverse()} label="exits" initial={10}>{(page) => <>{page.map((e) => (
                  <ExitProgress key={e.salt} exit={e} feed={rollups.find((r) => r.rollupId === e.rollupId)} />
                ))}</>}</Paged>
              </div>
            </Section>
          )}

          {(record.activity?.length ?? 0) > 0 && (
            <Section n={record.exits.length ? 8 : 7} title="Activity">
              <ActivityList items={record.activity ?? []} />
            </Section>
          )}
        </>
      )}
    </>
  );
}

function Section({ n, title, children, id }: { n: number; title: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="section" id={id}>
      <div className="section-head">
        <h2 className="step-head"><span className="step-n">0{n}</span> {title}</h2>
      </div>
      <div className="card">{children}</div>
    </section>
  );
}

// ------------------------------------------------------------- account

function CreateOrRestore({ onReady }: { onReady: (r: VaultRecord, k: Unlocked) => Promise<void> }) {
  const [mode, setMode] = useState<"create" | "restore">("create");
  const [pass, setPass] = useState("");
  const [pass2, setPass2] = useState("");
  const [file, setFile] = useState<VaultRecord>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const create = async () => {
    setError(undefined);
    if (pass !== pass2) return setError("The two passphrases differ");
    setBusy(true);
    try {
      const { record, keys } = await createAccount(pass, DEFAULT_ROLLUP, holdInTab);
      await onReady(record, keys);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const restore = async () => {
    setError(undefined);
    if (!file) return setError("Choose your backup file first");
    setBusy(true);
    try {
      const keys = await unlock(file, pass, holdInTab);
      await onReady(file, keys);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid" style={{ gap: 12 }}>
      <div className="row" role="tablist">
        <button className={`tab ${mode === "create" ? "on" : ""}`} onClick={() => setMode("create")} role="tab" aria-selected={mode === "create"}>Create a rollup account</button>
        <button className={`tab ${mode === "restore" ? "on" : ""}`} onClick={() => setMode("restore")} role="tab" aria-selected={mode === "restore"}>Restore from a backup</button>
      </div>
      {mode === "create" ? (
        <>
          <p className="small muted" style={{ margin: 0 }}>Your key is made and kept in this browser, encrypted. <strong>Keep the backup file: losing it and this browser's data loses your balance.</strong></p>
          <More label="About this key">
            <p>A new key is made from 32 random bytes in this browser. It is stored here, encrypted with your passphrase, and never sent anywhere. You
            will download a backup file next: <strong>losing both this browser&apos;s data and the backup loses your rollup balance.</strong></p>
          </More>
          <input className="input" type="password" autoComplete="new-password" placeholder={`Passphrase (at least ${MIN_PASSPHRASE} characters)`} value={pass} onChange={(e) => setPass(e.target.value)} />
          <input className="input" type="password" autoComplete="new-password" placeholder="Passphrase again" value={pass2} onChange={(e) => setPass2(e.target.value)} />
          <div className="row">
            <button className="btn" disabled={busy || pass.length < MIN_PASSPHRASE} onClick={create}>{busy ? "Creating…" : "Create rollup account"}</button>
          </div>
        </>
      ) : (
        <>
          <input
            className="input"
            type="file"
            accept="application/json,.json"
            onChange={async (e) => {
              setError(undefined);
              const f = e.target.files?.[0];
              if (!f) return;
              try {
                setFile(parseBackup(await f.text()));
              } catch (err) {
                setFile(undefined);
                setError(errText(err));
              }
            }}
          />
          {file && <p className="small muted" style={{ margin: 0 }}>Account {file.accountId.slice(0, 16)}…, {file.exits.length} saved exit(s).</p>}
          <input className="input" type="password" autoComplete="current-password" placeholder="Passphrase" value={pass} onChange={(e) => setPass(e.target.value)} />
          <div className="row">
            <button className="btn" disabled={busy || !file || !pass} onClick={restore}>{busy ? "Unlocking…" : "Restore"}</button>
          </div>
        </>
      )}
      {error && <p className="small" style={{ color: "var(--bad)", margin: 0 }}>{error}</p>}
    </div>
  );
}

function UnlockForm({ record, onUnlocked }: { record: VaultRecord; onUnlocked: (k: Unlocked) => void }) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <form
      className="grid"
      style={{ gap: 10 }}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(undefined);
        try {
          onUnlocked(await unlock(record, pass, holdInTab));
        } catch (err) {
          setError(errText(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="small muted" style={{ margin: 0 }}>Rollup account <span className="mono">{record.accountId.slice(0, 16)}…</span> is stored in this browser, locked.</p>
      <div className="row">
        <input className="input" type="password" autoComplete="current-password" placeholder="Passphrase" value={pass} onChange={(e) => setPass(e.target.value)} />
        <button className="btn" disabled={busy || !pass}>{busy ? "Unlocking…" : "Unlock"}</button>
      </div>
      {error && <p className="small" style={{ color: "var(--bad)", margin: 0 }}>{error}</p>}
    </form>
  );
}

function AccountCard({ record, keys, backedUp, onBackup, onLock }: { record: VaultRecord; keys: Unlocked; backedUp: boolean; onBackup: () => void; onLock: () => void }) {
  return (
    <div className="grid" style={{ gap: 10 }}>
      {!backedUp && (
        <div className="banner warn">
          <div>
            <strong>Download a backup now</strong>
            <span className="small">
              It holds your encrypted key and the salt of every exit. Download a fresh one after each withdrawal: without the salt, that exit&apos;s
              money cannot be collected.
            </span>
          </div>
        </div>
      )}
      <dl className="kv">
        <dt>Account id</dt>
        <dd><Hash value={keys.accountId} full /></dd>
        <dt>Created</dt>
        <dd>{dateTime(record.createdAt)}</dd>
      </dl>
      <div className="row">
        <button className="btn" onClick={onBackup}>Download backup</button>
        <button className="icon-btn" onClick={onLock}>Lock</button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Stays unlocked in this tab, refreshes included, until you close the tab or press Lock.</p>
    </div>
  );
}

// ------------------------------------------------------------- balance and nonce

/** The block a transaction landed in, read through the site's chain relay (QoreChain's REST sends no CORS headers). */
async function txHeight(hash: string): Promise<number | undefined> {
  try {
    const r = await fetch(`/api/chain/cosmos/tx/v1beta1/txs/${hash.replace(/^0x/i, "").toUpperCase()}`);
    const h = Number((await r.json())?.tx_response?.height);
    return Number.isFinite(h) && h > 0 ? h : undefined;
  } catch {
    return undefined;
  }
}

/** The account after every inbox entry so far, from /api/account (null: this rollup is not followed that way). */
interface InboxAccount { found: boolean; balance: string; nonce: string; seq: number; height: number; at: number }
/** A payment the rollup has not applied after this long was refused by it (not enough balance, or a wrong nonce). */
const REFUSED_AFTER_MS = 10 * 60_000;

/**
 * The account as it stands now, and what this browser sent that is not in it yet. On a rollup the
 * team's account-state service follows, this is the state after every inbox entry so far, seconds
 * old (a based rollup's inbox fixes each entry's effect once its block is final; the next batch must
 * commit to it). Elsewhere it is the watchers' feed, as of the last batch they re-executed.
 */
function useAccountNow(record: VaultRecord, feed: RollupFeed | undefined, rollupId: string) {
  const mine = (record.activity ?? []).filter((a) => a.rollupId === rollupId);
  const recent = mine.some((a) => Date.now() - a.at < 20 * 60_000);
  const inboxQ = useQuery({
    queryKey: ["inbox-account", rollupId, record.accountId],
    queryFn: async (): Promise<InboxAccount | null> => {
      const r = await fetch(`/api/account/${rollupId}/${record.accountId}`, { cache: "no-store" });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`account state: HTTP ${r.status}`);
      return r.json();
    },
    // every 3 s while something of this browser's may be on its way, otherwise every 30 s
    refetchInterval: recent ? 3_000 : 30_000,
    refetchIntervalInBackground: recent,
    retry: 1,
  });
  const inbox = inboxQ.data;
  const source: "inbox" | "feed" = inbox ? "inbox" : "feed";
  const acct = inbox ? (inbox.found ? { balance: BigInt(inbox.balance), nonce: BigInt(inbox.nonce) } : null) : feedAccount(feed, record.accountId);
  let deposits: Activity[] = [], outgoing: Activity[] = [], refused: Activity[] = [];
  if (acct !== undefined) {
    const nonce = acct?.nonce ?? 0n;
    const later = mine.filter((a) => a.kind !== "deposit" && a.nonce !== undefined && BigInt(a.nonce) >= nonce);
    if (inbox) {
      deposits = mine.filter((a) => a.kind === "deposit" && (a.height ? a.height > inbox.height : a.at > inbox.at));
      outgoing = later.filter((a) => Date.now() - a.at < REFUSED_AFTER_MS);
      refused = later.filter((a) => Date.now() - a.at >= REFUSED_AFTER_MS);
    } else {
      const batches = feed?.batches ?? [];
      const lastBatchMs = Math.max(0, ...batches.map((x) => x.submittedTime * 1000));
      // Compare blocks only when the newest batch has its block in the feed; the feed leaves
      // `submission` empty on some batches, and an older batch's block would keep a counted deposit "on its way".
      const newest = batches.reduce<(typeof batches)[number] | undefined>((m, x) => (!m || x.index > m.index ? x : m), undefined);
      const lastHeight = newest?.submission?.height;
      deposits = mine.filter((a) => a.kind === "deposit" && (a.height && lastHeight ? a.height >= lastHeight : a.at > lastBatchMs));
      outgoing = later;
    }
  }
  const counted = acct?.balance ?? 0n;
  const out = outgoing.reduce((s, a) => s + BigInt(a.amountUqor), 0n);
  const inn = deposits.reduce((s, a) => s + BigInt(a.amountUqor), 0n);
  // the nonce to sign with: the account's, plus this browser's payments not applied yet. Refused ones
  // are skipped, so one refused payment no longer puts every later one out of step.
  const localNext = BigInt(record.nextNonce?.[rollupId] ?? "0");
  const fromAcct = (acct?.nonce ?? 0n) + BigInt(outgoing.length);
  const nextNonce = source === "inbox" ? fromAcct : fromAcct > localNext ? fromAcct : localNext;
  return {
    source, inbox, acct, deposits, outgoing, refused, counted, nextNonce,
    /** What can be spent now: the account less this browser's payments on their way. */
    spendable: acct === undefined ? undefined : counted - out,
    /** The balance once everything on its way is applied. */
    expected: counted + inn - out,
    any: deposits.length + outgoing.length > 0,
  };
}

/** While something is on its way and the rollup is not followed from its inbox, read the feed every 20 s. */
function FastFeed({ record, feed, rollupId }: { record: VaultRecord; feed?: RollupFeed; rollupId: string }) {
  const now = useAccountNow(record, feed, rollupId);
  useRollup(now.any && now.source === "feed" ? rollupId : undefined, 20_000);
  return null;
}

function BalanceView({ record, feed, rollupId }: { record: VaultRecord; feed?: RollupFeed; rollupId: string }) {
  const now = useAccountNow(record, feed, rollupId);
  const { acct, deposits, outgoing, refused, counted, source } = now;
  const all = record.activity ?? [];
  if (acct === undefined) {
    const inn = all.filter((a) => a.kind === "deposit" && a.rollupId === rollupId).reduce((s, a) => s + BigInt(a.amountUqor), 0n);
    const out = all.filter((a) => a.kind !== "deposit" && a.rollupId === rollupId).reduce((s, a) => s + BigInt(a.amountUqor), 0n);
    return (
      <div className="grid" style={{ gap: 6 }}>
        <div className="stat"><div className="value">{qorFromUqor((inn - out).toString())}<small>QOR, estimated</small></div></div>
        <p className="small muted" style={{ margin: 0 }}>
          Estimated from this browser&apos;s own deposits and payments until the watchers publish balances.
        </p>
      </div>
    );
  }
  const moving = deposits.length + outgoing.length > 0;
  return (
    <div className="grid" style={{ gap: 10 }}>
      <div className="stat">
        <div className="value">{qorFromUqor(now.expected.toString())}<small>QOR{moving ? ", once what is on its way is counted" : ""}</small></div>
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {moving ? <>{qorFromUqor(counted.toString())} QOR counted so far, </> : null}
        {source === "inbox"
          ? <>up to date{now.inbox ? ` with every transaction on this rollup (the latest ${ago(now.inbox.at)})` : ""}.</>
          : <>as of the rollup&apos;s last checked batch{feed?.updatedAt ? ` (checked ${ago(feed.updatedAt)})` : ""}.</>}
        {acct === null && !moving && " This account has no balance on this rollup yet."}
      </p>
      {(moving || refused.length > 0) && (
        <ul className="arriving" aria-live="polite">
          {deposits.map((a) => <Arriving key={`d${a.at}`} a={a} rollupId={rollupId} source={source} />)}
          {outgoing.map((a) => <Arriving key={`o${a.nonce}`} a={a} rollupId={rollupId} source={source} />)}
          {refused.map((a) => <Arriving key={`r${a.nonce}${a.at}`} a={a} rollupId={rollupId} source={source} refused />)}
        </ul>
      )}
    </div>
  );
}

/** One deposit or payment the watchers have not counted yet, with a moving bar and what it waits for. */
function Arriving({ a, rollupId, source, refused }: { a: Activity; rollupId: string; source: "inbox" | "feed"; refused?: boolean }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, []);
  const mins = (Date.now() - a.at) / 60_000;
  const slow = mins > 20;
  const amount = qorFromUqor(a.amountUqor);
  const title =
    refused ? <>&minus;{amount} QOR {a.kind === "withdraw" ? "withdrawal" : "payment"} not applied</>
    : a.kind === "deposit" ? <>+{amount} QOR deposit on its way</>
    : a.kind === "withdraw" ? <>&minus;{amount} QOR withdrawal</>
    : <>&minus;{amount} QOR sent</>;
  const why = refused
    ? <>{rollupId} did not apply this {a.kind === "withdraw" ? "withdrawal" : "payment"}: it was more than the account held, or signed out of order. Nothing left your account, and your next payment is signed in order again.</>
    : a.kind === "deposit"
      ? slow
        ? <>Taking longer than usual. Your deposit is safe on QoreChain{a.txHash ? <> (<Hash value={a.txHash} tx />)</> : null}; it is added as soon as the rollup records it.</>
        : source === "inbox"
          ? <>Arriving, usually within a few seconds. This updates by itself; no need to refresh.</>
          : <>Arriving. It counts once {rollupId}&apos;s team posts its next batch (they decide how often: seconds on some rollups, 10 minutes or more on others), then within about 5 minutes of that, once our watchers have re-checked it. Your deposit is already safe on QoreChain. This updates by itself.</>
      : <>{a.kind === "withdraw" ? "Its payout is shown under Instant exits below. " : ""}Your balance updates {source === "inbox" ? "within about a minute" : "once the rollup records it"}. This updates by itself.</>;
  return (
    <li className={slow || refused ? "slow" : undefined}>
      <div className="row" style={{ gap: 8 }}>
        <strong>{title}</strong>
        <span className="spacer" />
        <span className="small muted">{mins < 1 ? "just now" : ago(a.at)}</span>
      </div>
      {!refused && <div className="progress" aria-hidden="true"><span /></div>}
      <div className="small muted">{why}</div>
    </li>
  );
}

// ------------------------------------------------------------- deposit, send, withdraw

type Tab = "deposit" | "send" | "withdraw";

function Actions(props: {
  record: VaultRecord;
  keys: Unlocked;
  rollupId: string;
  feed?: RollupFeed;
  evm?: Address;
  native?: string;
  update: (fn: (r: VaultRecord) => VaultRecord) => Promise<VaultRecord | undefined>;
}) {
  const { record, keys, rollupId, feed, evm, native, update } = props;
  const now = useAccountNow(record, feed, rollupId);
  /** Refuse a payment the rollup would refuse: more than the account can spend now. */
  const checkFunds = (amt: bigint) => {
    if (now.spendable === undefined || amt <= now.spendable) return;
    const have = now.spendable > 0n ? now.spendable : 0n;
    throw new Error(`You can spend ${qorFromUqor(have.toString())} QOR on ${rollupId} right now${now.deposits.length ? "; a deposit still on its way is added within seconds" : ""}.`);
  };
  const [tab, setTab] = useState<Tab>("deposit");
  const [amount, setAmount] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: ReactNode }>();
  const uqor = parseQor(amount);
  // once QoreX is connected, a "Connect QoreX first" refusal no longer applies: clear it
  useEffect(() => {
    if ((evm || native) && msg && !msg.ok && typeof msg.text === "string" && msg.text.startsWith("Connect QoreX first")) setMsg(undefined);
  }, [evm, native, msg]);

  // the same choice doWithdraw makes: the cheapest pool (main or LaneHub lane) that can pay now
  const route = useQuery({
    queryKey: ["route", rollupId, uqor?.toString()],
    queryFn: async () => {
      const r = await routeExit(rollupId, uqor!);
      if (!r.options.length) throw new Error("No pool serves this rollup");
      return r;
    },
    enabled: tab === "withdraw" && !!uqor && uqor > 0n,
    staleTime: 15_000,
  });
  const chosen = route.data ? route.data.best ?? route.data.options[0] : undefined;
  const estimate = { data: chosen?.estimate };
  const [stages, setStages] = useState<WithdrawStage[]>();
  const [lastSealed, setLastSealed] = useState<ExitRecord>();

  const log = (a: Activity, extra?: (r: VaultRecord) => void) =>
    update((r) => {
      r.activity = [...(r.activity ?? []), a];
      extra?.(r);
      return r;
    });

  const doDeposit = async () => {
    if (!native) throw new Error("Connect QoreX first: the deposit is signed by your QoreX wallet");
    if (!uqor || uqor < MIN_DEPOSIT_UQOR) throw new Error("The chain's minimum deposit is 1 QOR");
    // QOR left on this account's deposit key by an interrupted deposit is used first, so nothing is sent twice
    const onKey = await depositKey(keys).then((k) => balanceUqor(k.address)).catch(() => 0n);
    if (onKey < uqor + DEPOSIT_FEE_UQOR) try {
      const res = await deposit({ depositor: native, rollupId, accountId: keys.accountId, amountUqor: uqor });
      await log({ kind: "deposit", rollupId, amountUqor: uqor.toString(), at: Date.now(), txHash: res.txHash, height: res.height ?? (await txHeight(res.txHash)) });
      setMsg({ ok: true, text: <>Deposited. Transaction <Hash value={res.txHash.toUpperCase()} tx />{res.shield !== "shielded" && <> (post-quantum layer: {res.shield})</>}. It shows under Balance as on its way{now.source === "inbox" ? ", and counts within seconds" : ", and counts once the rollup batches it and the watchers\u2019 feed catches up, usually a few minutes"}.</> });
      return;
    } catch (e) {
      if (!qorexCannotShowDeposit(e)) throw e;
    }
    // QoreX cannot sign the rollup deposit yet: it signs a plain transfer to this account's deposit key,
    // and the key, made in this browser from your rollup seed, signs the deposit itself
    const say = (text: ReactNode) => setMsg({ ok: true, text });
    const r = await depositThroughKey({
      keys,
      native,
      rollupId,
      amountUqor: uqor,
      onStage: (stage, detail) =>
        say(stage === "transfer"
          ? <>QoreX cannot sign a rollup deposit yet, so it will ask you to approve a plain transfer of {qorFromUqor(uqor.toString())} QOR plus a small fee to this account&apos;s deposit key <Hash value={detail ?? ""} />.</>
          : stage === "register"
            ? "Setting up your deposit address (first deposit only)…"
            : "Moving your deposit into the rollup…"),
    });
    await log({ kind: "deposit", rollupId, amountUqor: uqor.toString(), at: Date.now(), txHash: r.depositTx, height: await txHeight(r.depositTx) });
    setMsg({ ok: true, text: <>Deposited. Transaction <Hash value={r.depositTx} tx />{r.transferTx && <>, approved in QoreX <Hash value={r.transferTx} tx /></>}. It shows under Balance as on its way{now.source === "inbox" ? ", and counts within seconds" : ", and counts once the rollup batches it and the watchers\u2019 feed catches up, usually a few minutes"}.</> });
  };

  const doSend = async () => {
    const dest = to.trim().replace(/^0x/, "").toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(dest)) throw new Error("That is not an account ID: it is 64 letters and digits, copied from the other person's wallet");
    if (dest === keys.accountId) throw new Error("That is your own account");
    if (!uqor || uqor <= 0n) throw new Error("Enter an amount");
    checkFunds(uqor);
    const nonce = now.nextNonce;
    const tx = signTransfer(keys, rollupId, nonce, uqor, dest);
    const { id } = await relay(rollupId, tx);
    await log({ kind: "send", rollupId, amountUqor: uqor.toString(), at: Date.now(), relayId: id, to: dest, nonce: nonce.toString() }, (r) => {
      r.nextNonce = { ...(r.nextNonce ?? {}), [rollupId]: (nonce + 1n).toString() };
    });
    setMsg({ ok: true, text: "Sent. It reaches their account within about a minute." });
  };

  const doWithdraw = async () => {
    if (!evm) throw new Error("Connect QoreX first: the instant exit pays your QoreX account");
    if (!uqor || uqor <= 0n) throw new Error("Enter an amount");
    checkFunds(uqor);
    setLastSealed(undefined);
    const st = newStages();
    const mark = (key: WithdrawStage["key"], state: StepState, detail?: ReactNode) => {
      const i = st.findIndex((x) => x.key === key);
      st[i] = { ...st[i], state, ...(detail !== undefined ? { detail } : {}) };
      setStages([...st]);
    };
    setStages([...st]);
    let current: WithdrawStage["key"] = "route";
    // set once the exit is saved: if the relay then refuses it, nothing left the browser, so the
    // saved exit and the nonce it took are given back (otherwise it shows as "on its way" forever)
    let undo: (() => Promise<unknown>) | undefined;
    try {
      // pick the cheapest pool that can pay now: Wicketgate's main pool or any LaneHub lane
      mark("route", "now");
      const route = await routeExit(rollupId, uqor);
      if (!route.best) throw new Error(route.options[0]?.estimate.blocker ?? "No pool serves this rollup");
      const best = route.best;
      const pool = best.pool;
      mark("route", "done", <>{best.label}, the best of {route.options.length} option{route.options.length === 1 ? "" : "s"}; fee {qorFromWei(best.estimate.feeWei, 4)} QOR</>);

      current = "sign";
      mark("sign", "now");
      const { salt, exitAddr } = await newExitAddress(evm, pool);
      const nonce = now.nextNonce;
      const tx = signWithdrawal(keys, rollupId, nonce, uqor, exitAddr);
      const exit: ExitRecord = { rollupId, salt, exitAddr, beneficiary: evm, amountUqor: uqor.toString(), nonce: nonce.toString(), createdAt: Date.now(), pool, poolLabel: best.label };
      // Save the salt before anything leaves the browser.
      await update((r) => {
        r.exits = [...r.exits, exit];
        r.nextNonce = { ...(r.nextNonce ?? {}), [rollupId]: (nonce + 1n).toString() };
        return r;
      });
      undo = () =>
        update((r) => {
          r.exits = r.exits.filter((x) => x.salt !== salt);
          if (r.nextNonce?.[rollupId] === (nonce + 1n).toString()) r.nextNonce = { ...r.nextNonce, [rollupId]: nonce.toString() };
          return r;
        });
      mark("sign", "done", <>Signed in your browser with a post-quantum key (ML-DSA-44); the recovery details were saved here first</>);

      current = "relay";
      mark("relay", "now");
      const posted = await relay(rollupId, tx);
      undo = undefined; // posted: from here the saved exit is what recovers the money
      mark("relay", "done", "it goes onto the rollup within seconds");

      current = "seal";
      const queued = await requestExit({
        rollupId,
        beneficiary: evm,
        salt,
        amountUqor: uqor,
        pool,
        onStage: (stage) => {
          if (stage === "sealing") mark("seal", "now");
          else {
            mark("seal", "done", <>Post-quantum encryption (ML-KEM-1024); key {fp(EXIT_OPERATOR_KEY.fingerprint)}</>);
            current = "send";
            mark("send", "now");
          }
        },
      });
      mark("send", "done", "the server only ever sees the encrypted request");
      const saved = { ...exit, relayId: posted.id, exitId: queued.id, sealedText: queued.sealedText };
      await update((r) => {
        r.exits = r.exits.map((x) => (x.salt === salt ? saved : x));
        r.activity = [...(r.activity ?? []), { kind: "withdraw", rollupId, amountUqor: uqor.toString(), at: Date.now(), relayId: posted.id, exitId: queued.id, nonce: nonce.toString(), exitAddr }];
        return r;
      });
      setLastSealed(saved);
      setMsg({ ok: true, text: <>Your withdrawal is on its way to your QoreX account{native ? <> (<span className="mono">{native.slice(0, 10)}…{native.slice(-6)}</span>)</> : null}. Follow it under Instant exits below. Download a fresh backup now: you need it to recover this withdrawal if anything goes wrong.</> });
    } catch (e) {
      // shown on the failed step, so the general message below the form stays empty
      const onStep = (why: string) => {
        mark(current, "bad", why);
        return Object.assign(new Error(why), { onStep: true });
      };
      if (undo) {
        await undo().catch(() => {});
        throw onStep(`${errText(e)} Nothing left your browser and your balance is unchanged; try again in a minute.`);
      }
      // `current` also moves on inside requestExit's onStage callback, which TypeScript cannot follow
      const at = current as WithdrawStage["key"];
      if (at === "seal" || at === "send") {
        throw onStep(`${errText(e)} Your withdrawal is already on the rollup and its recovery details are saved in this browser: download a backup now, and tell the team if it is not paid.`);
      }
      throw onStep(errText(e));
    }
  };

  const run = async () => {
    setBusy(true);
    setMsg(undefined);
    try {
      if (tab === "deposit") await doDeposit();
      else if (tab === "send") await doSend();
      else await doWithdraw();
      setAmount("");
    } catch (e) {
      // a withdrawal that failed at one of its steps already says why on that step
      if (!(e as { onStep?: boolean })?.onStep) setMsg({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid" style={{ gap: 12 }}>
      <div className="row" role="tablist">
        {(["deposit", "send", "withdraw"] as Tab[]).map((t) => (
          <button key={t} className={`tab ${tab === t ? "on" : ""}`} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setMsg(undefined); setStages(undefined); setLastSealed(undefined); }}>
            {t === "deposit" ? "Deposit" : t === "send" ? "Send" : "Withdraw instantly"}
          </button>
        ))}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {tab === "deposit" && <>Move QOR from your QoreX wallet into your account on <span className="mono">{rollupId}</span>. QoreX asks you to approve one transfer. Minimum 1 QOR.</>}
        {tab === "send" && <>Send QOR to someone else&apos;s account on <span className="mono">{rollupId}</span>. Signed here in your browser; nothing to approve in QoreX.</>}
        {tab === "withdraw" && <>Get your QOR out of <span className="mono">{rollupId}</span> and into your QoreX wallet in about half a minute. Without Wicketgate you would wait out the rollup&apos;s safety period first: an hour on this testnet, often a week on other rollups. A small fee goes to the people whose money pays you early.</>}
      </p>
      {tab === "send" && <input className="input" placeholder="Their account ID (they can copy it from their wallet)" value={to} onChange={(e) => setTo(e.target.value)} spellCheck={false} />}
      <div className="row">
        <input className="input" inputMode="decimal" placeholder="Amount in QOR" value={amount} onChange={(e) => { setAmount(e.target.value); if (msg && !msg.ok) setMsg(undefined); }} style={{ flex: "0 1 220px" }} aria-label="Amount in QOR" />
        <button className="btn" disabled={busy || !uqor || (tab === "withdraw" && !!route.data && !route.data.best)} onClick={run}>
          {busy ? "Working…" : tab === "deposit" ? "Deposit with QoreX" : tab === "send" ? "Sign and send" : "Withdraw instantly"}
        </button>
      </div>
      {amount && !uqor && <p className="small" style={{ color: "var(--bad)", margin: 0 }}>Enter an amount like 2 or 0.5 (up to 6 decimals).</p>}
      {tab === "deposit" && rollupId === "wicketgate-pay" && NET.chainId === "qorechain-diana" && <TestFunds accountId={keys.accountId} />}
      {tab === "withdraw" && uqor && uqor > 0n && (
        <div className="small">
          {route.isLoading ? (
            <span className="muted">Asking every pool that serves {rollupId} for a quote…</span>
          ) : route.error ? (
            <span style={{ color: "var(--bad)" }}>Could not read the pools: {errText(route.error)}</span>
          ) : estimate.data ? (
            <>
            {route.data && <RouteTable options={route.data.options} best={route.data.best} />}
            <dl className="kv">
              <dt>You receive</dt><dd><strong>{qorFromWei(estimate.data.payoutWei, 6)} QOR</strong></dd>
              <dt>Fee</dt><dd>{qorFromWei(estimate.data.feeWei, 6)} QOR ({Number(estimate.data.feeBps) / 100}%{estimate.data.tipWei > 0n && <> plus a {qorFromWei(estimate.data.tipWei, 4)} QOR execution fee</>})</dd>
              <dt>Paid to</dt><dd>{evm ? <><span className="mono">{native ? `${native.slice(0, 10)}…${native.slice(-6)}` : `${evm.slice(0, 8)}…${evm.slice(-6)}`}</span> <span className="muted">(your QoreX account)</span></> : "your QoreX account, once connected"}</dd>
              {estimate.data.blocker && <><dt>Cannot exit</dt><dd style={{ color: "var(--bad)" }}>{estimate.data.blocker}</dd></>}
              <dt>Before payment</dt><dd className="muted">{chosen?.kind === "preconf" ? "This is exactly what you receive." : "The exact amount is confirmed in about a minute and shown below."}</dd>
            </dl>
            </>
          ) : null}
        </div>
      )}
      {tab === "withdraw" && stages && (
        <ol className="timeline card" style={{ background: "var(--surface-2)" }} aria-live="polite">
          {stages.map((x) => (
            <Step key={x.key} state={x.state} title={x.state === "done" ? x.done : x.label}>{x.detail}</Step>
          ))}
        </ol>
      )}
      {tab === "withdraw" && lastSealed?.sealedText && <SealedBadge exit={lastSealed} />}
      {msg && <div className={`banner ${msg.ok ? "ok" : "bad"}`}><div className="small">{msg.text}</div></div>}
    </div>
  );
}

// ------------------------------------------------------------- withdraw stages, routing, sealing

interface WithdrawStage {
  key: "route" | "sign" | "relay" | "seal" | "send";
  label: string;
  done: string;
  state: StepState;
  detail?: ReactNode;
}

function newStages(): WithdrawStage[] {
  return [
    { key: "route", label: "Finding the fastest, cheapest way to pay you…", done: "Payout route chosen", state: "wait" },
    { key: "sign", label: "Signing your withdrawal…", done: "Withdrawal signed", state: "wait" },
    { key: "relay", label: "Sending your withdrawal…", done: "Withdrawal sent", state: "wait" },
    { key: "seal", label: "Encrypting your payout request so only Wicketgate can read it…", done: "Encrypted ✓", state: "wait" },
    { key: "send", label: "Queuing your payout…", done: "Queued for payout", state: "wait" },
  ];
}

const fp = (hex: string) => `${hex.slice(0, 8)}…${hex.slice(-4)}`;

function RouteTable({ options, best }: { options: RouteOption[]; best?: RouteOption }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div className="small" style={{ marginBottom: 6 }}>
        <strong>{best ? <>Paid by the {best.label.replace(/ \(0x[0-9a-f]+…\)$/i, "")}{best.kind === "preconf" ? ", seconds after posting" : ""} · fee {qorFromWei(best.estimate.feeWei, 4)} QOR</> : "No pool can pay this exit right now"}</strong>
      </div>
      {options.length > 1 && (
        <More label="Why this pool">
        <div className="table-wrap">
          <table>
            <thead><tr><th>Pool</th><th className="num">Fee</th><th className="num">You receive</th><th>Can pay now</th></tr></thead>
            <tbody>
              {options.map((o) => (
                <tr key={o.pool} style={o.pool === best?.pool ? { background: "var(--accent-soft)" } : undefined}>
                  <td>{o.label}{o.pool === best?.pool && <> <Pill tone="ok">chosen</Pill></>}</td>
                  <td className="num">{qorFromWei(o.estimate.feeWei, 4)} QOR</td>
                  <td className="num">{qorFromWei(o.estimate.payoutWei, 4)} QOR</td>
                  <td style={{ whiteSpace: "normal" }}>{o.estimate.blocker ? <span style={{ color: "var(--bad)" }}>{o.estimate.blocker}</span> : <Pill tone="ok">yes</Pill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted" style={{ margin: "6px 0 0" }}>Chosen for you: the fastest pool that can pay, then the cheapest. Nothing to pick.</p>
        </More>
      )}
    </div>
  );
}

/** Shows that the exit request left this browser sealed, to which key, and exactly what the server received. */
function SealedBadge({ exit }: { exit: ExitRecord }) {
  const [show, setShow] = useState(false);
  if (!exit.sealedText) return null;
  const seen = JSON.stringify({ rollupId: exit.rollupId, sealed: exit.sealedText });
  return (
    <div className="sealed">
      <div className="row" style={{ gap: 8 }}>
        <Pill tone="ok">Encrypted ✓ post-quantum</Pill>
        <span className="small">
          only Wicketgate&apos;s payout service can read it (ML-KEM-1024, key <code>{fp(EXIT_OPERATOR_KEY.fingerprint)}</code>,
          <a href={EXIT_OPERATOR_KEY.chainUrl} target="_blank" rel="noreferrer">the key on chain ↗</a>)
        </span>
        <span className="spacer" />
        <button className="icon-btn" onClick={() => setShow((v) => !v)} aria-expanded={show}>
          {show ? "Hide" : "What the server saw"}
        </button>
      </div>
      {show && (
        <div style={{ marginTop: 8 }}>
          <p className="small muted" style={{ margin: "0 0 6px" }}>
            The exact body this browser sent to <code>/api/exit</code>: the rollup id and {exit.sealedText.length.toLocaleString()} characters of
            ciphertext. Your address, amount and salt are inside it, readable only with the operator&apos;s private key.
          </p>
          <pre className="ciphertext">{seen}</pre>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------- exit progress

type StepState = "done" | "now" | "wait" | "bad";

/** Seconds since the withdrawal was requested, ticking until it is paid (then frozen). */
function LiveClock({ from, stopped, to }: { from: number; stopped: boolean; to?: number }) {
  const [now, setNow] = useState(() => Date.now());
  const [end, setEnd] = useState<number>();
  useEffect(() => {
    if (stopped) { setEnd((e) => to ?? e ?? Date.now()); return; }
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [stopped, to]);
  const secs = Math.max(0, Math.floor(((end ?? now) - from) / 1000));
  const text = secs < 120 ? `${secs}` : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
  return (
    <div className={`live-clock${stopped ? " stopped" : ""}`} aria-live="off">
      <span className="num">{text}</span><span className="unit">{secs < 120 ? "s" : "min"}</span>
    </div>
  );
}

function Step({ state, title, children }: { state: StepState; title: string; children?: ReactNode }) {
  return (
    <li className={`step ${state}`}>
      <span className="dot" aria-hidden="true" />
      <div>
        <div className="step-title">{title}</div>
        {children && <div className="small muted">{children}</div>}
      </div>
    </li>
  );
}

function ExitProgress({ exit, feed }: { exit: ExitRecord; feed?: RollupFeed }) {
  const relayQ = useQuery({
    queryKey: ["relay", exit.relayId],
    queryFn: () => relayStatus(exit.relayId!),
    enabled: !!exit.relayId,
    refetchInterval: (q) => (q.state.data?.status === "queued" ? 10_000 : false),
  });
  const exitQ = useQuery({
    queryKey: ["exit", exit.exitId],
    queryFn: () => exitStatus(exit.exitId!),
    enabled: !!exit.exitId,
    // queued: every 10 s; not paid instantly: every 30 s until the collector has paid it out
    refetchInterval: (q) => (q.state.data?.status === "queued" ? 10_000 : q.state.data?.status === "failed" && q.state.data?.collect && !["collected", "failed"].includes(q.state.data.collect.status) ? 30_000 : false),
  });
  const batch = useMemo(
    () => feed?.batches.find((b) => b.withdrawals?.some((w) => w.recipientEvm.toLowerCase() === exit.exitAddr.toLowerCase())),
    [feed, exit.exitAddr],
  );
  const paid = exitQ.data?.status === "paid";
  const failed = exitQ.data?.status === "failed";
  const pre = isPreconfPool(exit.pool);
  const quote = useQuery({
    queryKey: ["quote", exit.rollupId, batch?.index, exit.amountUqor],
    queryFn: () => quoteExit(exit.rollupId, batch!.index, BigInt(exit.amountUqor), exit.pool),
    enabled: !!batch && !paid && !failed && !pre,
    refetchInterval: 20_000,
  });

  const rs = relayQ.data?.status;
  const verified = batch && batch.verdict === "match";
  const confirmed = !!batch?.pool?.confirmed;

  // how far along the four steps we are, for the rail that fills behind them
  const reached = paid ? 4 : confirmed ? 3 : batch ? 2 : rs === "posted" ? 1 : 0;
  return (
    <div className={`card live-exit${paid ? " is-paid" : ""}${failed ? " is-failed" : ""}`}>
      <div className="live-head">
        <div>
          <div className="live-amount">{qorFromUqor(exit.amountUqor)} QOR <span>from <span className="mono">{exit.rollupId}</span></span></div>
          <div className="small muted">{paid ? "Paid. The money is in your QoreX wallet." : failed ? (/did not apply/.test(String(exitQ.data?.error ?? "")) ? "Not paid: the rollup did not apply this withdrawal, so nothing left your account." : "Not paid instantly; it still reaches you the normal way.") : "On its way. Each step lights up as it happens."}</div>
        </div>
        <LiveClock from={exit.createdAt} stopped={paid || failed} to={exitQ.data?.doneAt} />
      </div>
      {paid && <div className="paid-burst" aria-hidden="true"><i /><i /><i /></div>}
      {pre ? (
        <ol className="timeline live-steps" style={{ ["--reached" as string]: paid ? 3 : rs === "posted" ? 1 : 0 }}>
          <Step state={rs === "posted" ? "done" : rs === "failed" ? "bad" : exit.relayId ? "now" : "wait"} title={rs === "posted" ? "Posted to the rollup" : rs === "failed" ? "The relay could not post it" : "Waiting for the relay to post it"}>
            {relayQ.data?.txHash && <Hash value={relayQ.data.txHash} tx />}
            {relayQ.data?.error}
          </Step>
          <Step state={paid ? "done" : failed ? "bad" : rs === "posted" ? "now" : "wait"} title={paid ? "Confirmed by two independent checkers" : "Two independent checkers are confirming it"}>
            Each checks your withdrawal on its own and puts its own money behind it (signed with ML-DSA-87).
          </Step>
          <Step state={paid ? "done" : failed ? "bad" : "wait"} title={paid ? (batch ? "Paid to your QoreX wallet" : "Paid, before the rollup even batched it") : failed ? "Not paid instantly" : "Paying you"}>
            {exitQ.data?.txHash && <Hash value={exitQ.data.txHash} />}
            {failed && <>{exitQ.data?.error} <Collected c={exitQ.data?.collect} /> Keep your backup file: you need it to recover this withdrawal.</>}
          </Step>
          {paid && batch && (
            <Step state="done" title={`Batched afterwards, in batch ${batch.index}`}>
              <Link href={`/r/${exit.rollupId}/${batch.index}`}>{dateTime(batch.submittedTime * 1000)}</Link> · the payout did not wait for it
            </Step>
          )}
        </ol>
      ) : (
      <ol className="timeline live-steps" style={{ ["--reached" as string]: reached }}>
          <Step state={rs === "posted" ? "done" : rs === "failed" ? "bad" : exit.relayId ? "now" : "wait"} title={rs === "posted" ? "Posted to the rollup" : rs === "failed" ? "The relay could not post it" : "Waiting for the relay to post it"}>
            {relayQ.data?.txHash && <Hash value={relayQ.data.txHash} tx />}
            {relayQ.data?.error}
          </Step>
          <Step state={batch || paid ? "done" : rs === "posted" ? "now" : "wait"} title={batch ? `Included in batch ${batch.index}` : paid ? "Included in a batch" : "Waiting for the rollup to include it"}>
            {batch && <Link href={`/r/${exit.rollupId}/${batch.index}`}>{dateTime(batch.submittedTime * 1000)}</Link>}
          </Step>
          <Step state={paid ? "done" : !batch ? "wait" : verified ? (confirmed ? "done" : "now") : "bad"} title={paid ? (confirmed ? `Verified by ${batch!.pool!.watchers.length} watchers` : "Verified by the watchers") : !batch ? "Verified by the watchers" : !verified ? "The watchers found this batch wrong" : confirmed ? `Verified by ${batch.pool!.watchers.length} watchers` : "Watchers are checking it"}>
            {quote.data && !paid && (
              <>
                {quote.data.text}
                {quote.data.ok && <> · you receive {qorFromWei(quote.data.payoutWei, 6)} QOR</>}
              </>
            )}
          </Step>
          <Step state={paid ? "done" : failed ? "bad" : confirmed ? "now" : "wait"} title={paid ? "Paid to your QoreX wallet" : failed ? "Not paid instantly" : "Paying you"}>
            {exitQ.data?.txHash && <Hash value={exitQ.data.txHash} />}
            {paid && exitQ.data?.exitAddr && (
              exitQ.data.exitAddr.toLowerCase() === exit.exitAddr.toLowerCase()
                ? <> · paid against <Hash value={exitQ.data.exitAddr} />, the exit address saved in this browser</>
                : <span style={{ color: "var(--bad)" }}> · the operator reports exit address <Hash value={exitQ.data.exitAddr} />, not the one saved here (<Hash value={exit.exitAddr} />)</span>
            )}
            {failed && <>{exitQ.data?.error} {exitQ.data?.collect ? <Collected c={exitQ.data.collect} /> : <>The money is still yours: it is paid to your QoreX wallet once the rollup&apos;s safety period ends.</>} Keep your backup file: you need it to recover this withdrawal.</>}
          </Step>
        </ol>
      )}
      {paid && exitQ.data?.txHash && (
        <p className="live-follow"><Link href={`/follow/${exitQ.data.txHash}`} className="text-link">Follow this exit, step by step →</Link></p>
      )}
      {exit.sealedText && <div style={{ marginTop: 10 }}><SealedBadge exit={exit} /></div>}
      {paid && (
        <div className="moves">
          <p className="moves-title">Use the money</p>
          <div className="moves-grid">
            <ForwardOverIbc exit={exit} />
            <SwapIntoToken exit={exit} />
            <PayQorexRequest />
          </div>
        </div>
      )}
      <p className="small muted" style={{ margin: "10px 0 0" }}>
        {exit.poolLabel ? <>From the {exit.poolLabel}. </> : null}Exit address <Hash value={exit.exitAddr} /> (saved in this browser) · <Link href={`/track/${exit.exitAddr}`}>track it</Link>
      </p>
    </div>
  );
}

/**
 * Test funds for a first visit: QoreX 0.4.5 cannot sign a rollup deposit yet, so the team's demo
 * account deposits 2 test QOR into this rollup account (once per account). Nothing is held for the
 * visitor: the deposit is credited to their account on the rollup when the next batch carries it.
 */
function TestFunds({ accountId }: { accountId: string }) {
  const [state, setState] = useState<{ id?: string; status?: string; txHash?: string | null; error?: string | null }>({});
  useEffect(() => {
    if (!state.id || state.status === "done" || state.status === "failed") return;
    const t = setInterval(async () => {
      const r = await fetch(`/api/drip/${state.id}`);
      if (!r.ok) return;
      const j = await r.json();
      setState((s) => ({ ...s, status: j.status, txHash: j.txHash, error: j.error }));
    }, 3000);
    return () => clearInterval(t);
  }, [state.id, state.status]);
  const ask = async () => {
    setState({ status: "asking" });
    const r = await fetch("/api/drip", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ accountId }) });
    const j = await r.json().catch(() => ({}));
    setState(r.ok ? { id: j.id, status: "queued" } : { status: "failed", error: j.error ?? `HTTP ${r.status}` });
  };
  return (
    <div className="small muted" style={{ marginTop: 4 }}>
      {!state.status && <>Testnet only: no test QOR? <button className="btn ghost small" onClick={ask}>Get 2 test QOR</button> added to your account for free.</>}
      {(state.status === "asking" || state.status === "queued") && <>Adding 2 test QOR to your account…</>}
      {state.status === "done" && <>Deposited 2 test QOR into your rollup account{state.txHash && <> (<Hash value={state.txHash} tx />)</>}. Your balance shows it once the next batch carries it, usually within a minute or two.</>}
      {state.status === "failed" && <span style={{ color: "var(--bad)" }}>No test funds: {state.error}</span>}
    </div>
  );
}

/** Once an exit is paid: pay someone's QoreX payment request (pay link) with it, in one signature. */
function PayQorexRequest() {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: ReactNode }>();
  let req: ReturnType<typeof parsePayLink> | undefined, problem: string | undefined;
  if (link.trim()) { try { req = parsePayLink(link); } catch (e) { problem = errText(e) as string; } }
  const go = async () => {
    if (!req) return;
    setBusy(true); setOut(undefined);
    try {
      const r = await payQorexRequest(req);
      setOut({ ok: true, text: <>Paid {qorFromUqor(req.amountUqor.toString())} QOR to {req.handle ? <strong>@{req.handle}</strong> : null} <span className="mono">{req.to}</span>: <Hash value={r.txHash.toUpperCase()} tx />. Their QoreX marks the request received.</> });
    } catch (e) {
      setOut({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="move">
      <h4>Pay a QoreX request</h4>
      <p className="small muted">Paste a QoreX pay link; one signature.</p>
      <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://link.qore.network/pay?..." aria-label="QoreX pay link" style={{ width: "100%" }} />
      {problem && <div className="small" style={{ color: "var(--bad)", marginTop: 6 }}>{problem}</div>}
      {req && (
        <>
          <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: "wrap" }}>
            <span className="small">Pay <strong>{qorFromUqor(req.amountUqor.toString())} QOR</strong> to {req.handle ? <strong>@{req.handle} </strong> : null}<span className="mono">{req.to}</span>{req.note ? <> for &quot;{req.note}&quot;</> : null}</span>
            <Pill tone="ok" title="The public key in the link hashes to the receiving address, so the link cannot name someone else's key">Recipient key verified ✓</Pill>
            <button className="btn" disabled={busy} onClick={go}>{busy ? "Paying…" : "Pay this request"}</button>
          </div>
          <p className="small muted" style={{ margin: "6px 0 0" }}>Check the amount yourself: this page cannot verify its signature yet.</p>
          <More label="Why">
            <p>The key in this link belongs to the receiving address. The amount&apos;s signature is checked by QoreX when paid there; QoreX hasn&apos;t
            published its signed format for other wallets yet, so this page cannot check it. Make sure the amount is the one you expect.</p>
          </More>
        </>
      )}
      {out && <div className={`banner ${out.ok ? "ok" : "warn"}`} style={{ marginTop: 8 }}><div className="small">{out.text}</div></div>}
    </div>
  );
}

/** Once an exit is paid: turn the QOR into any token QoreChain's native AMM trades against it, in one signature. */
function SwapIntoToken({ exit }: { exit: ExitRecord }) {
  const [amount, setAmount] = useState(qorFromUqor(((BigInt(exit.amountUqor) * 99n) / 100n).toString()));
  const uqor = parseQor(amount);
  const routes = useQuery({ queryKey: ["swap-routes", uqor?.toString()], queryFn: () => swapRoutes(uqor!), enabled: !!uqor && uqor > 0n, staleTime: 30_000, retry: 5, retryDelay: (n) => Math.min(1500 * 2 ** n, 15_000) });
  const [pick, setPick] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: ReactNode }>();
  const chosen = routes.data?.find((r) => r.denom === pick) ?? routes.data?.[0];
  const fmt = (v: bigint, d: number) => (Number(v) / 10 ** d).toLocaleString(undefined, { maximumFractionDigits: Math.min(8, d) });
  const go = async () => {
    if (!chosen || !uqor) return;
    setBusy(true); setOut(undefined);
    try {
      const r = await swapPaidExit(chosen, uqor);
      setOut({ ok: true, text: <>Swapped into {chosen.symbol} (at least {fmt(r.minOut, chosen.decimals)}): <Hash value={r.txHash.toUpperCase()} tx /></> });
    } catch (e) {
      setOut({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="move">
      <h4>Swap it into a token</h4>
      <p className="small muted">QoreChain&apos;s native AMM; one signature, at most 3% below the quote on each hop.</p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <input className="input" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="QOR to swap" style={{ flex: "0 1 110px" }} />
        <span className="small muted">QOR into</span>
        <select className="input" value={chosen?.denom ?? ""} onChange={(e) => setPick(e.target.value)} aria-label="Token" style={{ flex: "1 1 160px" }}>
          {(routes.data ?? []).map((r) => <option key={r.denom} value={r.denom}>{r.symbol}: ≈ {fmt(r.amountOut, r.decimals)}{r.hops.length > 1 ? " (via fUSD)" : ""}</option>)}
        </select>
        <button className="btn" disabled={busy || !chosen} onClick={go}>{busy ? "Swapping…" : chosen ? `Swap into ${chosen.symbol}` : routes.isLoading ? "Reading pools…" : "No route"}</button>
      </div>
      {out && <div className={`banner ${out.ok ? "ok" : "warn"}`} style={{ marginTop: 8 }}><div className="small">{out.text}</div></div>}
    </div>
  );
}

/** Once an exit is paid: send it on to the user's own address on Osmosis, Injective or the Cosmos Hub, in one signature. */
function ForwardOverIbc({ exit }: { exit: ExitRecord }) {
  const [dest, setDest] = useState<IbcDestination>("osmosis");
  const [amount, setAmount] = useState(qorFromUqor(((BigInt(exit.amountUqor) * 99n) / 100n).toString()));
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ ok: boolean; text: ReactNode }>();
  const go = async () => {
    setBusy(true);
    setOut(undefined);
    try {
      const uqor = parseQor(amount);
      if (!uqor || uqor <= 0n) throw new Error("Enter an amount");
      const r = await forwardOverIbc({ dest, amountUqor: uqor, evm: exit.beneficiary });
      setOut({ ok: true, text: <>Sent to <span className="mono">{r.receiver}</span> on {r.destination.name} (<Hash value={r.txHash.toUpperCase()} tx />). The relayer usually delivers in under a few minutes{r.destination.explorer ? <>: <a href={r.destination.explorer(r.receiver)} target="_blank" rel="noreferrer">check the balance there ↗</a></> : null}. If it is never delivered, it is refunded here after 15 minutes.</> });
    } catch (e) {
      setOut({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="move">
      <h4>Send it to another chain</h4>
      <p className="small muted">IBC to your own address on any of the 10 networks connected to QoreChain; one signature.</p>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <select className="input" value={dest} onChange={(e) => setDest(e.target.value as IbcDestination)} aria-label="Destination chain" style={{ flex: "1 1 160px" }}>
          {Object.entries(IBC_DESTINATIONS).map(([k, d]) => <option key={k} value={k}>{d.name}</option>)}
        </select>
        <input className="input" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount to send on, in QOR" style={{ flex: "0 1 110px" }} />
        <span className="small muted">QOR</span>
        <button className="btn" disabled={busy} onClick={go}>{busy ? "Sending…" : `Send to ${IBC_DESTINATIONS[dest].name}`}</button>
      </div>
      {out && <div className={`banner ${out.ok ? "ok" : "warn"}`} style={{ marginTop: 8 }}><div className="small">{out.text}</div></div>}
    </div>
  );
}

/** What the collector has done with an exit that was not paid instantly. */
function Collected({ c }: { c?: { status: string; txHash?: string; note?: string } }) {
  if (!c) return null;
  if (c.status === "collected") return <strong>Collected to your address{c.txHash ? <> (<Hash value={c.txHash} tx />)</> : null}.</strong>;
  if (c.status === "failed") return <>Collection stopped: {c.note}.</>;
  return <>Being collected for you: {c.note ?? "once its batch is final"}.</>;
}

function ActivityList({ items }: { items: Activity[] }) {
  return (
    <Paged items={[...items].reverse()} label="activity" initial={10}>{(page) => (
    <ul className="activity">
      {page.map((a, i) => (
        <li key={`${a.at}-${i}`}>
          <span className="when" title={dateTime(a.at)}>{ago(a.at)}</span>
          <span>
            {a.kind === "deposit" ? "Deposited" : a.kind === "send" ? "Sent" : "Withdrew"} <strong>{qorFromUqor(a.amountUqor)} QOR</strong>
            {a.kind === "deposit" ? " into " : a.kind === "send" ? " on " : " from "}
            <span className="mono">{a.rollupId}</span>
            {a.to && <> to <span className="mono">{a.to.slice(0, 10)}…</span></>}
            {a.txHash && <> · <Hash value={a.txHash.toUpperCase()} tx /></>}
            {a.exitAddr && <> · <Link href={`/track/${a.exitAddr}`}>track</Link></>}
          </span>
        </li>
      ))}
    </ul>
    )}</Paged>
  );
}

