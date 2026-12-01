import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Red_Hat_Mono, Schibsted_Grotesk } from "next/font/google";
import { Providers } from "./providers";
import { Shell } from "../components/Layout";
import "../styles.css";

// Schibsted Grotesk (a newspaper house face) and Red Hat Mono: readable, and not the Inter/JetBrains pair
// most generated sites use.
const sans = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = Red_Hat_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Wicketgate Board", template: "%s · Wicketgate" },
  description:
    "Every QoreChain rollup batch re-executed by independent post-quantum watchers, and the instant-exit pool behind them.",
  // The tab icon is app/icon.svg (the lattice mark); naming one here would override it.
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <body>
        <Providers>
          <Shell>{children}</Shell>
        </Providers>
      </body>
    </html>
  );
}
