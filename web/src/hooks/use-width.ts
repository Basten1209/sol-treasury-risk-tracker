"use client";

import { useEffect, useRef, useState } from "react";

/** The rendered width of a container, so SVG charts draw at 1:1 and keep their text size. Before
 * the first measurement (and on the server) it is `initial`; the SVG scales to fit meanwhile. */
export function useWidth(initial: number, min = 280) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(min, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [min]);
  return [ref, w] as const;
}
