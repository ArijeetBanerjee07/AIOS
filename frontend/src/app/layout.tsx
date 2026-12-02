import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "StrataKube AI (AIOS) — Adaptive Cloud Resource Optimization",
  description:
    "Adaptive Intelligent Cloud Resource Optimization, Validation & Autonomous Orchestration Platform",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link
          href="https://fonts.googleapis.com/css2?family=Work+Sans:wght@500;600;700&family=DM+Sans:wght@400;500;600;700&family=DM+Mono:wght@400;500&display=swap"
          rel="stylesheet"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:wght,FILL@100..700,0..1&display=block"
          rel="stylesheet"
        />
      </head>
      <body className="bg-surface text-on-surface font-body antialiased min-h-screen">
        {children}
      </body>
    </html>
  );
}
