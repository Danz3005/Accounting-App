import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { Nav } from "@/components/nav";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Ledger", template: "%s · Ledger" },
  description: "Double-entry accounting",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full bg-slate-50 text-slate-900">
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-slate-900 px-3 py-5 md:flex">
          <div className="mb-6 px-3">
            <div className="text-lg font-semibold tracking-tight text-white">Ledger</div>
            <div className="text-xs text-slate-400">Double-entry accounting</div>
          </div>
          <Nav />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="border-b border-slate-200 bg-slate-900 px-4 py-3 md:hidden">
            <span className="font-semibold text-white">Ledger</span>
            <div className="mt-2 [&_nav]:flex-row [&_nav]:flex-wrap">
              <Nav />
            </div>
          </div>
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 md:px-8">{children}</main>
        </div>
      </body>
    </html>
  );
}
