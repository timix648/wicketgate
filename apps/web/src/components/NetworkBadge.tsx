import { NET } from "../lib/config";

// The footer's network line: the testnet links to its explorer, and the wallet it works with is shown.
export function NetworkBadge() {
  return (
    <span className="network-badge" title={`${NET.name}, EVM chain id ${NET.evmChainId}`}>
      <a href={NET.explorer} target="_blank" rel="noreferrer"><strong>QoreChain testnet</strong></a>. Mainnet coming soon.
      <span className="with-qorex">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/qorex.png" alt="" width={16} height={16} style={{ verticalAlign: "-3px", borderRadius: 4, margin: "0 5px 0 10px" }} />
        Works with QoreX
      </span>
    </span>
  );
}
