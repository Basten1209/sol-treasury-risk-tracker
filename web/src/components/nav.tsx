"use client";

import { Popover } from "@base-ui/react/popover";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import Menu from "@carbon/icons-react/es/Menu";
import Moon from "@carbon/icons-react/es/Moon";
import Sun from "@carbon/icons-react/es/Sun";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useSyncExternalStore } from "react";

const PAGES = [
  { href: "/", label: "Overview" },
  { href: "/stress", label: "Stress test" },
  { href: "/onchain", label: "Onchain" },
  { href: "/methodology", label: "Methodology" },
];
const COMPANIES = ["FWDI", "DFDV", "UPXI", "HSDT"];
const option = "flex items-center gap-3 px-3 py-2 text-sm font-medium hover:bg-muted aria-current:bg-muted aria-current:text-sol";

export function NavLinks({ pathname }: { pathname: string | null }) {
  const [open, setOpen] = useState(false);
  const company = COMPANIES.find((t) => pathname === `/company/${t}`);
  const pages = (className: string) =>
    PAGES.map((n) => (
      <Link key={n.href} href={n.href} onClick={() => setOpen(false)} aria-current={pathname === n.href ? "page" : undefined} className={className}>
        {n.label}
      </Link>
    ));
  return (
    <nav className="order-last flex h-full items-center gap-5 lg:order-none lg:gap-3 xl:gap-8" aria-label="Main">
      {pages("nav-link hidden lg:flex")}
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger className="nav-link" aria-current={company ? "true" : undefined}>
          <Menu className="size-5 lg:hidden" aria-hidden />
          <span className="sr-only lg:hidden">Navigation</span>
          <span className="hidden lg:inline">{company ?? "Companies"}</span>
          <ChevronDown className="hidden size-3.5 lg:block" aria-hidden />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner align="end" sideOffset={-3} className="z-50">
            <Popover.Popup className="w-52 border bg-popover py-1 shadow-md">
              <div className="mb-1 border-b pb-1 lg:hidden">{pages(option)}</div>
              <Popover.Title className="px-3 py-2 text-xs font-medium text-muted-foreground">Companies</Popover.Title>
              {COMPANIES.map((t) => (
                <Link key={t} href={`/company/${t}`} onClick={() => setOpen(false)} aria-current={company === t ? "page" : undefined} className={option}>
                  <span className="font-mono">{t}</span>
                </Link>
              ))}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </nav>
  );
}

const subscribe = () => () => {};

export function Nav() {
  const pathname = usePathname();
  // The URL in the cached shell can differ from the browser's URL.
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return <NavLinks pathname={hydrated ? pathname : null} />;
}

export function ThemeSwitch() {
  function toggle() {
    const light = document.documentElement.classList.toggle("light");
    try {
      localStorage.setItem("navrift-theme", light ? "light" : "dark");
    } catch {
      // Storage may be blocked. The current tab can still switch palettes.
    }
  }
  return (
    <button className="icon-button" type="button" onClick={toggle} title="Switch color theme" aria-label="Switch color theme">
      <Moon className="size-[18px] dark:hidden" />
      <Sun className="hidden size-[18px] dark:block" />
    </button>
  );
}
