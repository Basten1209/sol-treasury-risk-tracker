import Image from "next/image";

export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2 text-base font-bold tracking-wider">
      <Image src="/icon.svg" alt="" width={24} height={23} unoptimized />
      NAVRIFT
    </span>
  );
}
