import type { Metadata } from "next";
import AdminDashboard from "@/components/admin/AdminDashboard";

// The page shell is public and static; the data comes from /api/admin/*, which the backend only
// answers for admins (404 for everyone else, and then this page renders "Not found").
export const metadata: Metadata = {
  title: "Admin",
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export default function AdminPage() {
  return <AdminDashboard />;
}
