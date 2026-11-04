import { PageShell } from "@/components/PageShell";

export default function LegalLayout({ children }: LayoutProps<"/">) {
  return (
    <PageShell>
      <article className="legal">{children}</article>
    </PageShell>
  );
}
