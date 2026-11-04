import Link from "next/link";

const LINKS = [
  ["/pricing", "Pricing"],
  ["/contact", "Contact"],
  ["/privacy", "Privacy"],
  ["/terms", "Terms"],
  ["/disclaimer", "Disclaimer"],
] as const;

export function LegalFooter() {
  return (
    <footer className="border-t border-line px-4 py-5 sm:px-6">
      <nav aria-label="Legal" className="flex flex-wrap gap-x-5 gap-y-2 text-[12px] text-stone">
        {LINKS.map(([href, label]) => (
          <Link key={href} href={href} className="underline decoration-line-strong underline-offset-2 hover:text-ink hover:decoration-ink">
            {label}
          </Link>
        ))}
      </nav>
    </footer>
  );
}
