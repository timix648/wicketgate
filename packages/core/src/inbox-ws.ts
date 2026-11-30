// Wakes a caller when anything is posted or deposited to a rollup's inbox, from the chain's websocket,
// so followers read the chain's REST API only when something happened instead of polling it (the
// public endpoint limits each server's requests). Reconnects by itself, with backoff.
import { NET } from "./env.js";
import { inboxEntriesFromWs, type WsInboxEntry } from "./ws-entries.js";

export function onInboxActivity(cb: (rollupIds: Set<string>, entries: WsInboxEntry[]) => void, log: (m: string) => void = () => {}) {
  const url = process.env.QORE_RPC_WS ?? `${NET.rpc.replace(/^http/, "ws")}/websocket`;
  let backoff = 2000;
  const connect = () => {
    const ws = new WebSocket(url);
    ws.onopen = () => {
      backoff = 2000;
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 2, params: { query: "tm.event='Tx' AND rdk_data_posted.rollup_id EXISTS" } }));
      ws.send(JSON.stringify({ jsonrpc: "2.0", method: "subscribe", id: 3, params: { query: "tm.event='Tx' AND rdk_rollup_deposit.rollup_id EXISTS" } }));
      log(`subscribed to inbox posts and deposits on ${url}`);
    };
    ws.onmessage = (m) => {
      try {
        const result = JSON.parse(String(m.data)).result;
        const ev = result?.events ?? {};
        const ids = new Set<string>([...(ev["rdk_data_posted.rollup_id"] ?? []), ...(ev["rdk_rollup_deposit.rollup_id"] ?? [])]);
        if (ids.size) cb(ids, inboxEntriesFromWs(result));
      } catch {}
    };
    // reconnect exactly once per socket, however it ends
    let done = false;
    const retry = () => {
      if (done) return;
      done = true;
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      try { ws.close(); } catch {}
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    };
    ws.onclose = retry;
    ws.onerror = retry;
  };
  connect();
}
