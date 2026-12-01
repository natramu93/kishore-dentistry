import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { CLINIC_LOGO_PATH } from "@/lib/brand-assets";

async function buildLogoPage() {
  const source = await PDFDocument.create();
  const image = await source.embedPng(await readFile(path.join(process.cwd(), "public", CLINIC_LOGO_PATH.slice(1))));
  const page = source.addPage([1, 1]);
  page.drawImage(image, { x: 0, y: 0, width: 1, height: 1 });
  return source.save();
}

let logoPage: Promise<Uint8Array> | undefined;

/** Reuse the losslessly embedded original rather than decoding the full PNG for every bill. */
export async function embedClinicLogo(pdf: PDFDocument) {
  logoPage ??= buildLogoPage().catch((error: unknown) => {
    logoPage = undefined;
    throw error;
  });
  const [logo] = await pdf.embedPdf(await logoPage, [0]);
  return logo;
}
