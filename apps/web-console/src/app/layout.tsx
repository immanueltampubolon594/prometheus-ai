import type { Metadata } from "next";
import { Geist, Bodoni_Moda } from "next/font/google";
import { WorkspaceProvider } from "@/context/WorkspaceContext"; // Tambahkan provider shared state kita
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const bodoni = Bodoni_Moda({
  variable: "--font-bodoni",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

export const metadata: Metadata = {
  title: "PROMETHEUS-OS | Sovereign AI Workspace",
  description: "Enterprise Sovereign Cognitive Mesh",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className={`${geistSans.variable} ${bodoni.variable} antialiased font-sans bg-[#060913] text-gray-100`}>
        {/* WorkspaceProvider membungkus seluruh aplikasi agar Shared State Home <-> Code Workspace aktif */}
        <WorkspaceProvider>
          {children}
        </WorkspaceProvider>
      </body>
    </html>
  );
}