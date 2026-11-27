import type { Metadata } from "next";
import Panel from "@/components/admin/Panel";

export const metadata: Metadata = {
  title: "Panel de socios · Villars Padel Club",
  robots: { index: false, follow: false },
};

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <Panel>{children}</Panel>;
}
