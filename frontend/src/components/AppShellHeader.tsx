"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

interface AppShellHeaderProps {
  onImportClick?: () => void;
  activeMode?: "advisor" | "sandbox" | "autopilot" | "export";
  onModeChange?: (mode: "advisor" | "sandbox" | "autopilot" | "export") => void;
}

export function AppShellHeader({
  onImportClick,
  activeMode = "advisor",
  onModeChange,
}: AppShellHeaderProps) {
  const pathname = usePathname();

  const modes: Array<{
    id: "advisor" | "sandbox" | "autopilot" | "export";
    label: string;
    icon: string;
    ready: boolean;
  }> = [
    { id: "advisor", label: "AI Cloud Advisor", icon: "insights", ready: true },
    { id: "sandbox", label: "Kubernetes Sandbox", icon: "science", ready: false },
    { id: "autopilot", label: "AI Cloud Autopilot", icon: "deployed_code", ready: false },
    { id: "export", label: "Validate & Export", icon: "verified", ready: false },
  ];

  return (
    <header className="sticky top-0 z-20 bg-surface-container-lowest border-b border-outline-variant px-page-margin py-gutter-sm">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-gutter-md">
        {/* Brand Mark */}
        <Link href="/" className="flex items-center gap-gutter-sm group">
          <div className="w-8 h-8 rounded bg-primary text-on-primary flex items-center justify-center">
            <span className="material-symbols-outlined text-title-lg" aria-hidden="true">
              cloud_sync
            </span>
          </div>
          <div>
            <span className="font-headline text-title-lg text-on-surface block group-hover:text-primary transition-colors duration-state-change">
              StrataKube AI
            </span>
            <span className="font-body text-label-md text-on-surface-variant block">
              AIOS Adaptive Orchestration
            </span>
          </div>
        </Link>

        {/* Mode Switcher Tabs */}
        <nav aria-label="Platform modes">
          <div
            role="tablist"
            aria-label="Workspace modes"
            className="inline-flex flex-wrap items-center gap-gutter-xs p-gutter-xs rounded bg-surface-container-low border border-outline-variant"
          >
            {modes.map((m) => {
              const isSelected = activeMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => onModeChange?.(m.id)}
                  title={m.ready ? m.label : `${m.label} (Coming in Step 2/3)`}
                  className={`inline-flex items-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-sm transition-colors duration-state-change ${
                    isSelected
                      ? "bg-surface-container-lowest text-primary border border-outline-variant"
                      : "text-on-surface-variant hover:text-on-surface"
                  }`}
                >
                  <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                    {m.icon}
                  </span>
                  <span className="font-body text-label-lg">{m.label}</span>
                  {!m.ready && (
                    <span className="font-mono text-[10px] px-1.5 py-0.5 rounded-full bg-surface-container text-outline">
                      Next
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        {/* Global Header Actions */}
        <div className="flex items-center gap-gutter-sm">
          {onImportClick ? (
            <button
              type="button"
              onClick={onImportClick}
              className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                upload_file
              </span>
              <span className="font-body text-label-lg">Import Service</span>
            </button>
          ) : (
            <Link
              href="/import"
              className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                upload_file
              </span>
              <span className="font-body text-label-lg">Import Service</span>
            </Link>
          )}

          <Link
            href={pathname === "/dashboard" ? "/import" : "/dashboard"}
            className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors duration-state-change"
          >
            <span className="material-symbols-outlined text-title-md" aria-hidden="true">
              {pathname === "/dashboard" ? "add_circle" : "dashboard"}
            </span>
            <span className="font-body text-label-lg">
              {pathname === "/dashboard" ? "New Project" : "Open Dashboard"}
            </span>
          </Link>
        </div>
      </div>
    </header>
  );
}
