import Link from "next/link";
import { hasDatabase } from "@/lib/db";

export function NoData() {
  return (
    <div className="rounded-xl border border-dashed border-border p-8 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">No published data yet.</p>
      {!hasDatabase() && (
        <Link className="mt-2 inline-block text-sol underline" href="/brief">
          Explore a recorded stress brief without a database
        </Link>
      )}
      <p className="mt-2">
        Set <code>DATABASE_URL_READONLY</code>, then run <code>uv run datrisk ingest --backfill</code> and{" "}
        <code>uv run datrisk build</code> from the repository root.
      </p>
    </div>
  );
}
