import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center px-6">
      <h1 className="display text-[2.6rem]">That page isn&apos;t on the menu.</h1>
      <p className="mt-3 text-[14px] text-stone">
        <Link href="/" className="underline underline-offset-2">
          Back to MenuGoblin
        </Link>
      </p>
    </main>
  );
}
