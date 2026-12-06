export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 py-16">
      <h1 className="text-3xl font-semibold tracking-tight">SOL Treasury Risk Tracker</h1>
      <p className="text-base leading-7">
        Risk metrics for public companies that hold SOL: mNAV on enterprise value, cost-basis cushion,
        leverage to SOL and SOL per share. The dashboard is under construction; the data pipeline and
        database schema come first.
      </p>
      <footer className="mt-auto border-t border-black/10 pt-4 text-sm opacity-80 dark:border-white/15">
        Market and treasury data by{" "}
        <a className="underline" href="https://www.coingecko.com/" target="_blank" rel="noreferrer">
          CoinGecko
        </a>
        . Not financial advice.
      </footer>
    </main>
  );
}
