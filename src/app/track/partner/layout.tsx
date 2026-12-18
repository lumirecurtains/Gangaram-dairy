import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Partner Order Status — Gangaram",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function PartnerTrackLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
