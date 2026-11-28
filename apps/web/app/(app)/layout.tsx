"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { ProjectProvider } from "@/components/project-context";
import { CommandPalette } from "@/components/shell/command-palette";
import { Topbar } from "@/components/shell/topbar";
import { Sidebar } from "@/components/sidebar";
import { cn } from "@/components/ui";

const COLLAPSE_KEY = "mx-sidebar-collapsed";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    try { setCollapsed(localStorage.getItem(COLLAPSE_KEY) === "1"); } catch { /* storage unavailable */ }
  }, []);
  useEffect(() => { setMobileOpen(false); }, [path]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  const toggleCollapse = () => setCollapsed((c) => {
    try { localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1"); } catch { /* ignore */ }
    return !c;
  });

  return (
    <ProjectProvider>
      <div className="min-h-screen md:grid" style={{ gridTemplateColumns: `${collapsed ? 72 : 248}px minmax(0, 1fr)` }}>
        {/* desktop sidebar */}
        <div className="sticky top-0 hidden h-screen md:block">
          <Sidebar collapsed={collapsed} onToggleCollapse={toggleCollapse} onOpenPalette={() => setPalette(true)} />
        </div>
        {/* mobile drawer */}
        <div className={cn("fixed inset-0 z-50 bg-black/50 backdrop-blur-sm transition-opacity md:hidden", mobileOpen ? "opacity-100" : "pointer-events-none opacity-0")}
          onClick={() => setMobileOpen(false)} />
        <div className={cn("fixed inset-y-0 left-0 z-50 w-[272px] shadow-pop transition-transform duration-300 md:hidden", mobileOpen ? "translate-x-0" : "-translate-x-full")}>
          <Sidebar collapsed={false} onToggleCollapse={() => setMobileOpen(false)} onOpenPalette={() => { setMobileOpen(false); setPalette(true); }}
            onNavigate={() => setMobileOpen(false)} />
        </div>

        <div className="flex min-w-0 flex-col">
          <Topbar onMenu={() => setMobileOpen(true)} onOpenPalette={() => setPalette(true)} />
          <main key={path} className="mx-auto w-full max-w-[1440px] min-w-0 animate-rise px-4 pt-6 pb-16 md:px-8 md:pt-7">{children}</main>
        </div>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </ProjectProvider>
  );
}
