import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";
import { Providers } from "./providers";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Gangaram - Order Direct, Save on Fees",
  description:
    "Order food directly from your favourite restaurants. Better prices, no middleman fees.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html:
              'try{var t=window.localStorage.getItem("gangaram-theme");if(t==="dark"){document.documentElement.classList.add("dark");}else{document.documentElement.classList.remove("dark");}}catch(e){}try{var h=new Date().getHours();var m=h>=5&&h<16?"morning":h>=16&&h<21?"evening":"night";if(document.documentElement.setAttribute){document.documentElement.setAttribute("data-mood",m);}else if(document.documentElement.dataset){document.documentElement.dataset.mood=m;}}catch(e){}',
          }}
        />
      </head>
      <body className="min-h-full flex flex-col bg-[var(--bg)] text-[var(--text)]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 z-[9999] inline-flex items-center min-h-[44px] bg-[var(--primary-fill)] text-white px-4 py-2 rounded-xl font-bold shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          Skip to main content
        </a>
        <Providers>
          {children}
        </Providers>
      </body>
    </html>
  );
}
