import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { headers } from "next/headers";
import { Toaster } from "@/components/ui/sonner";
import { TIRUPUR_CLINIC } from "@/lib/clinic";
import { CLINIC_LOGO_PATH, CLINIC_LOGO_SIZE } from "@/lib/brand-assets";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: `${TIRUPUR_CLINIC.brandName} CRM`,
  description: `Clinic CRM for ${TIRUPUR_CLINIC.officialName}`,
  icons: {
    icon: { url: CLINIC_LOGO_PATH, type: "image/png", sizes: `${CLINIC_LOGO_SIZE}x${CLINIC_LOGO_SIZE}` },
    apple: { url: CLINIC_LOGO_PATH, type: "image/png" },
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // This request-time read forces dynamic rendering so Next can apply the
  // per-request CSP nonce to framework and page scripts.
  await headers();

  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        {children}
        <Toaster richColors position="top-right" />
      </body>
    </html>
  );
}
