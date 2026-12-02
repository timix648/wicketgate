// MsgDepositToRollup, encoded here. @qorechain/rdk 0.9.0 writes any amount of 2^31 uqor (2,147.48 QOR)
// or more as five zero bytes, which the chain rejects ("invalid length: tx parse error"); smaller
// deposits are unaffected. Same fields and wire format as the SDK's codec, with a correct uint64 varint.
import { createRdkRegistry } from "@qorechain/rdk";

export const DEPOSIT_TYPE_URL = "/qorechain.rdk.v1.MsgDepositToRollup";

export interface DepositFields { depositor: string; rollupId: string; account: Uint8Array; amount: bigint | string }

const varint = (n: bigint) => {
  const out: number[] = [];
  let v = n;
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
};
const field = (no: number, bytes: Uint8Array) => [...varint(BigInt((no << 3) | 2)), ...varint(BigInt(bytes.length)), ...bytes];

export function encodeDeposit(m: DepositFields): Uint8Array {
  const amount = BigInt(m.amount);
  if (amount < 0n || amount >= 1n << 64n) throw new Error("deposit amount out of range");
  const te = new TextEncoder();
  return Uint8Array.from([
    ...(m.depositor ? field(1, te.encode(m.depositor)) : []),
    ...(m.rollupId ? field(2, te.encode(m.rollupId)) : []),
    ...(m.account.length ? field(3, m.account) : []),
    ...(amount ? [...varint(4n << 3n), ...varint(amount)] : []),
  ]);
}

/** The rdk registry with MsgDepositToRollup encoded as above (for transactions the app builds itself). */
export function depositRegistry() {
  const r: any = createRdkRegistry();
  const sdk = r.lookupType(DEPOSIT_TYPE_URL);
  r.register(DEPOSIT_TYPE_URL, {
    encode: (m: DepositFields) => ({ finish: () => encodeDeposit(m) }),
    decode: (b: Uint8Array) => sdk.decode(b),
    fromPartial: (o: any) => ({ depositor: o.depositor ?? "", rollupId: o.rollupId ?? "", account: o.account ?? new Uint8Array(), amount: BigInt(o.amount ?? 0) }),
  });
  return r;
}
