import Link from "next/link";
import { AppShellHeader } from "@/components/AppShellHeader";

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col bg-surface text-on-surface">
      <AppShellHeader />

      <main className="flex-1 max-w-7xl w-full mx-auto px-page-margin py-section flex flex-col gap-section">
        {/* Hero Section */}
        <section className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-xl grid grid-cols-1 lg:grid-cols-12 gap-gutter-lg items-center">
          <div className="lg:col-span-7 flex flex-col gap-gutter-md">
            <span className="inline-flex w-fit items-center gap-gutter-xs px-gutter-sm py-gutter-xs rounded-full bg-secondary-container text-on-secondary-container font-body text-label-md">
              <span className="w-2 h-2 rounded-full bg-secondary" />
              AIOS · Adaptive Intelligent Cloud Orchestration
            </span>

            <h1 className="font-headline text-display-lg text-on-surface">
              Rightsize cloud workloads with stack-aware AI &amp; What-If simulation.
            </h1>

            <p className="font-body text-body-lg text-on-surface-variant max-w-2xl">
              Import any GitHub repository, zip archive, or Kubernetes config. AIOS scans your
              architecture, forecasts traffic demand, generates Economy, Balanced, and Performance
              plans, and explains every trade-off through a grounded AI Copilot.
            </p>

            <div className="flex flex-wrap items-center gap-gutter-sm pt-gutter-sm">
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors duration-state-change"
              >
                <span className="material-symbols-outlined text-title-md" aria-hidden="true">
                  insights
                </span>
                <span className="font-body text-label-lg">Go to Advisor Dashboard</span>
              </Link>

              <Link
                href="/import"
                className="inline-flex items-center gap-gutter-xs px-gutter-lg py-gutter-sm rounded-sm bg-surface-container-lowest text-on-surface border border-outline-variant hover:bg-surface-container-low transition-colors duration-state-change"
              >
                <span className="material-symbols-outlined text-title-md text-primary" aria-hidden="true">
                  upload_file
                </span>
                <span className="font-body text-label-lg">Import Project &amp; Metrics</span>
              </Link>
            </div>
          </div>

          <div className="lg:col-span-5 bg-surface-container-low border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md">
            <div className="flex items-center justify-between border-b border-outline-variant pb-gutter-sm">
              <span className="font-headline text-title-md text-on-surface">Platform Pipeline</span>
              <span className="font-mono text-mono-sm text-secondary">Step 2 Active</span>
            </div>

            <ol className="flex flex-col gap-gutter-sm font-body text-body-md">
              <li className="flex items-start gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-success mt-0.5">
                  check_circle
                </span>
                <div>
                  <span className="font-semibold text-on-surface block">1. Context &amp; Intake</span>
                  <span className="text-body-sm text-on-surface-variant">
                    GitHub repo scan, zip extraction, PDF parsing &amp; Neon DB storage.
                  </span>
                </div>
              </li>
              <li className="flex items-start gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-primary mt-0.5">
                  radio_button_checked
                </span>
                <div>
                  <span className="font-semibold text-primary block">
                    2. Stack-Aware Advisor &amp; What-If Simulator
                  </span>
                  <span className="text-body-sm text-on-surface-variant">
                    Economy / Balanced / Performance plans, CSV metric forecasting &amp; Copilot.
                  </span>
                </div>
              </li>
              <li className="flex items-start gap-gutter-sm">
                <span className="material-symbols-outlined text-title-md text-outline mt-0.5">
                  radio_button_unchecked
                </span>
                <div>
                  <span className="font-semibold text-on-surface-variant block">
                    3. Config Export &amp; Kubernetes Sandbox
                  </span>
                  <span className="text-body-sm text-outline">
                    Deployment YAML generator, Locust load tests &amp; automatic rollback.
                  </span>
                </div>
              </li>
            </ol>
          </div>
        </section>

        {/* 3 Feature Cards */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-gutter-lg">
          <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-sm">
            <span className="material-symbols-outlined text-headline-md text-primary">
              hub
            </span>
            <h2 className="font-headline text-title-lg text-on-surface">
              Stack-Aware Multi-Plan Engine
            </h2>
            <p className="font-body text-body-md text-on-surface-variant">
              Automatically adapts CPU, RAM, and replica bounds to your scanned frameworks (Next.js,
              FastAPI, AI/RAG, Playwright) and maps to AWS, GCP, or DigitalOcean SKUs.
            </p>
          </article>

          <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-sm">
            <span className="material-symbols-outlined text-headline-md text-secondary">
              query_stats
            </span>
            <h2 className="font-headline text-title-lg text-on-surface">
              Interactive What-If &amp; Forecasting
            </h2>
            <p className="font-body text-body-md text-on-surface-variant">
              Simulate 1.5x to 10x traffic surges or tighter monthly budgets live, and optionally
              upload CSV/JSON telemetry for scikit-learn trend forecasting.
            </p>
          </article>

          <article className="bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-sm">
            <span className="material-symbols-outlined text-headline-md text-primary">
              smart_toy
            </span>
            <h2 className="font-headline text-title-lg text-on-surface">
              Grounded AI Architecture Copilot
            </h2>
            <p className="font-body text-body-md text-on-surface-variant">
              Streams real-time explanations using your codebase architecture, active simulation
              numbers, and cloud pricing policies—strictly read-only for safety.
            </p>
          </article>
        </section>
      </main>
    </div>
  );
}
