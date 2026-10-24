import Link from "next/link";
import { LegalFooter } from "@/components/LegalFooter";

export default function LegalLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex h-14 items-center border-b border-line bg-canvas px-4 sm:px-6">
        <Link href="/" className="display text-[1.7rem] leading-none text-ink">
          BiteWise
        </Link>
      </header>
      <main className="mx-auto w-full max-w-2xl flex-1 px-4 pb-16 pt-10 sm:px-6">
        <article className="legal">{children}</article>
      </main>
      <LegalFooter />
    </div>
  );
}
