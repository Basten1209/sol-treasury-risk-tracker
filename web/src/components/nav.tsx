"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const PAGES = [
  { href: "/", label: "Overview" },
  { href: "/stress", label: "Stress test" },
  { href: "/onchain", label: "Onchain" },
  { href: "/methodology", label: "Methodology" },
];
const COMPANIES = ["FWDI", "DFDV", "UPXI", "HSDT"];

const item = (active: boolean) =>
  `rounded-md px-2.5 py-1 ${active ? "bg-foreground text-background font-medium" : "text-muted hover:bg-surface-2 hover:text-foreground"}`;

/** `pathname` null renders the links without an active state (the prerender fallback). */
export function NavLinks({ pathname }: { pathname: string | null }) {
  return (
    <nav className="flex flex-wrap items-center gap-x-1 gap-y-1 text-sm" aria-label="Main">
      {PAGES.map((n) => (
        <Link key={n.href} href={n.href} aria-current={pathname === n.href ? "page" : undefined} className={item(pathname === n.href)}>
          {n.label}
        </Link>
      ))}
      <span aria-hidden className="mx-1.5 hidden h-4 w-px bg-border sm:block" />
      {COMPANIES.map((t) => {
        const href = `/company/${t}`;
        return (
          <Link key={t} href={href} aria-current={pathname === href ? "page" : undefined} className={`${item(pathname === href)} font-mono text-[13px]`}>
            {t}
          </Link>
        );
      })}
    </nav>
  );
}

export function Nav() {
  return <NavLinks pathname={usePathname()} />;
}
