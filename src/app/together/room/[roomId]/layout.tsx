import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Together Room — Gangaram",
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function TogetherRoomLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
