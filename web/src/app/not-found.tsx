import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl rounded-xl border border-dashed border-border p-8 text-sm">
      <p className="text-base font-semibold">That page is not part of the dashboard.</p>
      <p className="mt-2 text-muted-foreground">
        Company pages exist for the companies the pipeline models. The overview lists them, with every other public holder of SOL.
      </p>
      <p className="mt-4 flex flex-wrap gap-x-4 gap-y-1">
        <Link href="/" className="font-medium text-sol underline">
          Overview
        </Link>
        <Link href="/stress" className="underline">
          Stress test
        </Link>
        <Link href="/methodology" className="underline">
          Methodology
        </Link>
      </p>
    </div>
  );
}
