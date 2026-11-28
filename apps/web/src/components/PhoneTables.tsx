"use client";
// Phone tables: each cell is labelled with its column heading (data-label), so on a narrow screen
// every row can be shown as a small card of "label: value" lines instead of a table that scrolls
// sideways. Runs on every page, and again whenever a table's rows change.
import { useEffect } from "react";
import { usePathname } from "next/navigation";

function label(root: ParentNode) {
  root.querySelectorAll<HTMLTableElement>(".table-wrap table").forEach((t) => {
    const heads = [...t.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").trim());
    if (!heads.length) return;
    t.querySelectorAll("tbody tr").forEach((tr) => {
      [...tr.children].forEach((td, i) => {
        if (!td.hasAttribute("data-label")) td.setAttribute("data-label", heads[i] ?? "");
      });
    });
  });
}

export function PhoneTables() {
  const path = usePathname();
  useEffect(() => {
    label(document);
    let t: ReturnType<typeof setTimeout> | undefined;
    const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => label(document), 120); });
    mo.observe(document.body, { childList: true, subtree: true });
    return () => { mo.disconnect(); clearTimeout(t); };
  }, [path]);
  return null;
}
