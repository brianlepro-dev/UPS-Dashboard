import type { Metadata, Viewport } from "next";
import { Hanken_Grotesk } from "next/font/google";
import { SessionProvider } from "next-auth/react";
import "./globals.css";

const hanken = Hanken_Grotesk({ subsets: ["latin"], variable: "--font-hanken", display: "swap" });

export const metadata: Metadata = {
  title: "Supply Chain Dashboard",
  description: "UPS freight and Saddle Creek PPL cost per unit by item series, channel and zone.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#0b2545" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={hanken.variable}>
      <body>
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
