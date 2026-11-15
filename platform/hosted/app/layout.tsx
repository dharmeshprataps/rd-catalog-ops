import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "rd.ai studio · Seller workspace",
  description: "Your collection, ready for customers. Add products, share Reels and take enquiries on WhatsApp.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
