"use client";

// Wallet connection, loaded only on /wallet so the board stays light. QoreX through
// @qorechain/qorex-rainbowkit; testnet only.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { WagmiProvider, createConfig, http } from "wagmi";
import { RainbowKitProvider, connectorsForWallets, darkTheme } from "@rainbow-me/rainbowkit";
import { getQorexEip1193Provider, qorechainTestnet, qorexWallet } from "@qorechain/qorex-rainbowkit";
import "@rainbow-me/rainbowkit/styles.css";

// QoreX is an injected wallet, so WalletConnect is never used; RainbowKit still asks for an id.
const projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ?? "wicketgate-qorex-only";

// Built when asked, not when this file loads: RainbowKit decides "installed" and wagmi tries to
// reconnect with whatever QoreX is there at that moment.
function makeConfig() {
  const connectors = connectorsForWallets(
    [{ groupName: "QoreChain", wallets: [() => qorexWallet({ pollAccountsOnFocus: true })] }],
    { appName: "Wicketgate", projectId },
  );
  return createConfig({
    chains: [qorechainTestnet],
    connectors,
    transports: { [qorechainTestnet.id]: http() },
    ssr: true,
  });
}

const qorexThere = () => typeof window !== "undefined" && getQorexEip1193Provider() !== undefined;

/**
 * Whether QoreX has appeared. The extension can arrive after the page's own code has run; without
 * looking again, the site offered "Get QoreX" to people who had it and forgot their connection on
 * every refresh. Nothing waits for this: the wallet setup is rebuilt once when QoreX turns up.
 */
function useQorex(): boolean {
  const [found, setFound] = useState(qorexThere);
  useEffect(() => {
    if (found) return;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      if (qorexThere()) return setFound(true);
      tries += 1;
      // every 100 ms for the first 3 s, then every second up to about half a minute
      if (tries < 60) timer = setTimeout(look, tries < 30 ? 100 : 1000);
    };
    look();
    return () => clearTimeout(timer);
  }, [found]);
  return found;
}

export function WalletProviders({ children }: { children: ReactNode }) {
  const found = useQorex();
  const config = useMemo(makeConfig, [found]);
  return (
    <WagmiProvider key={String(found)} config={config}>
      <RainbowKitProvider
        modalSize="compact"
        // the control-room palette; the connect dialog stays dark in either site theme
        theme={darkTheme({ accentColor: "#c6f23c", accentColorForeground: "#0b0e05", borderRadius: "large", overlayBlur: "small" })}
      >
        {children}
      </RainbowKitProvider>
    </WagmiProvider>
  );
}
