"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { InfoTooltip } from "@/components/InfoTooltip";

interface AppShellHeaderProps {
  activeMode?: "advisor" | "sandbox" | "autopilot" | "export";
  onModeChange?: (mode: "advisor" | "sandbox" | "autopilot" | "export") => void;
}

export function AppShellHeader({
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
    { id: "sandbox", label: "Kubernetes Sandbox", icon: "science", ready: true },
    { id: "autopilot", label: "FinOps & Guardrails", icon: "policy", ready: true },
    { id: "export", label: "Validate & Export", icon: "verified", ready: true },
  ];

  return (
    <header className="sticky top-0 z-30 bg-surface-container-lowest border-b border-outline-variant px-page-margin py-gutter-sm">
      <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-gutter-md">
        {/* Brand Mark */}
        <Link href="/" className="flex items-center gap-gutter-sm group shrink-0">
          <div className="w-9 h-9 rounded-lg bg-surface-container-low border border-outline-variant/80 flex items-center justify-center p-1 overflow-hidden">
            <img
              src="/logo.png"
              alt="CloudCure logo"
              className="w-full h-full object-contain"
            />
          </div>
          <div>
            <span className="font-headline text-title-lg text-on-surface block group-hover:text-primary transition-colors duration-state-change">
              CloudCure
            </span>
            <span className="font-body text-label-md text-on-surface-variant block">
              AIOS Cloud Optimizer
            </span>
          </div>
        </Link>

        {/* Single-Row Mode Switcher Tabs + Unified Advisor Info Icon */}
        <div className="flex items-center gap-gutter-sm min-w-0">
          <nav aria-label="Platform modes" className="overflow-x-auto">
            <div
              role="tablist"
              aria-label="Workspace modes"
              className="inline-flex items-center gap-gutter-xs p-gutter-xs rounded bg-surface-container-low border border-outline-variant whitespace-nowrap"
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

          <InfoTooltip
            title="How AI Cloud Advisor Works"
            align="right"
            items={[
              {
                label: "Codebase Scan",
                detail: "Reads your repo & docs to estimate baseline CPU and RAM.",
              },
              {
                label: "Traffic Forecast",
                detail: "Fits scikit-learn demand curves when CSV/JSON logs are uploaded.",
              },
              {
                label: "Multi-Plan Scoring",
                detail: "Ranks Economy, Balanced & Performance plans against budget & SLA.",
              },
              {
                label: "AI Copilot",
                detail: "Explains architecture and cost tradeoffs in real time via Groq LLM.",
              },
            ]}
          />
        </div>

        {/* Clean Single Right Action when not on Dashboard */}
        <div className="hidden sm:flex items-center gap-gutter-sm shrink-0">
          {pathname !== "/dashboard" ? (
            <Link
              href="/dashboard"
              className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                dashboard
              </span>
              <span className="font-body text-label-lg">Open Dashboard</span>
            </Link>
          ) : (
            <Link
              href="/"
              className="inline-flex items-center justify-center gap-gutter-xs px-gutter-md py-gutter-xs rounded-sm bg-surface-container-lowest text-on-surface-variant border border-outline-variant hover:text-on-surface hover:bg-surface-container-low transition-colors duration-state-change"
            >
              <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                home
              </span>
              <span className="font-body text-label-md">Home</span>
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
