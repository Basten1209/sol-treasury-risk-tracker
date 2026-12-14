export default function Loading() {
  return (
    <div role="status" className="space-y-6 motion-safe:animate-pulse">
      <span className="sr-only">Loading dashboard…</span>
      <div className="h-9 w-60 bg-muted" />
      <div className="h-4 w-2/3 bg-muted" />
      <div className="bg-muted h-80" />
      <div className="bg-muted h-64" />
    </div>
  );
}
