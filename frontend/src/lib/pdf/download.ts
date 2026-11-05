import { createElement } from "react";
import type { WeekPdfInput } from "./WeekPdf";

/** Build the A4 PDF in the browser and trigger a download. Loads the PDF renderer on first use only. */
export async function downloadWeekPdf(input: WeekPdfInput): Promise<void> {
  const [{ pdf }, mod] = await Promise.all([import("@react-pdf/renderer"), import("./WeekPdf")]);
  mod.registerPdfFonts(window.location.origin);
  // pdf() expects a <Document> element; WeekPdfDocument returns one.
  const element = createElement(mod.WeekPdfDocument, input) as unknown as Parameters<typeof pdf>[0];
  const blob = await pdf(element).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `menugoblin-week-${input.generatedAt.toISOString().slice(0, 10)}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
