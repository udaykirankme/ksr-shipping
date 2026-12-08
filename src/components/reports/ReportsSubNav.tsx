"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, Download, Globe2, IndianRupee, Users } from "lucide-react";
import { cn } from "@/lib/utils";

const REPORT_TABS = [
  {
    label: "Overview",
    href: "/admin/dashboard/reports",
    icon: BarChart3,
    exact: true,
  },
  {
    label: "Financials",
    href: "/admin/dashboard/reports/financials",
    icon: IndianRupee,
  },
  {
    label: "Customers",
    href: "/admin/dashboard/reports/customers",
    icon: Users,
  },
  {
    label: "Carriers & Destinations",
    href: "/admin/dashboard/reports/carriers",
    icon: Globe2,
  },
  {
    label: "Exports",
    href: "/admin/dashboard/reports/exports",
    icon: Download,
  },
] as const;

export function ReportsSubNav() {
  const pathname = usePathname() || "/admin/dashboard/reports";

  return (
    <nav
      aria-label="Reports Sections"
      className="bg-white/95 backdrop-blur-xs rounded-2xl border border-orange-100/80 p-1.5 shadow-xs overflow-x-auto"
    >
      <div className="flex items-center gap-1 min-w-max">
        {REPORT_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive =
            "exact" in tab && tab.exact
              ? pathname === tab.href
              : pathname === tab.href || pathname.startsWith(`${tab.href}/`);

          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={cn(
                "inline-flex items-center gap-2 px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-all whitespace-nowrap",
                isActive
                  ? "bg-orange-500 text-white shadow-sm"
                  : "text-gray-600 hover:bg-orange-50/80 hover:text-orange-600"
              )}
            >
              <Icon
                className={cn(
                  "w-4 h-4 shrink-0",
                  isActive ? "text-white" : "text-gray-400"
                )}
              />
              <span>{tab.label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
