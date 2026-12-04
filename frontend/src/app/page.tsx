import Link from "next/link";
import GradientWaves from "@/components/GradientWaves";
import { AnimatedHeroDashboard } from "@/components/AnimatedHeroDashboard";

const ECOSYSTEM = [
  { name: "Kubernetes", icon: "deployed_code" },
  { name: "Docker Desktop", icon: "dns" },
  { name: "AWS EKS", icon: "cloud" },
  { name: "GCP GKE", icon: "hub" },
  { name: "Azure AKS", icon: "stacks" },
  { name: "Helm Charts", icon: "package_2" },
  { name: "KEDA", icon: "bolt" },
  { name: "GitHub Actions", icon: "terminal" },
];

const PAIN_POINTS = [
  {
    title: "30–45% Wasted Cloud Spend",
    desc: "Teams over-provision CPU & RAM 'just to be safe', silently inflating AWS, GCP, and Azure bills every month.",
    icon: "money_off",
  },
  {
    title: "Blind Autoscaling & OOMKills",
    desc: "Static manifests are never burst-tested before production, causing pod crashes and p95 latency spikes under real traffic.",
    icon: "warning",
  },
  {
    title: "Unverified AI-Generated YAML",
    desc: "Generic chatbots output root containers, missing readiness probes, or schema errors that fail when applied to a real cluster.",
    icon: "code_off",
  },
];

const CLOUDCURE_SOLUTIONS = [
  {
    title: "Real Kubernetes Pod Proof",
    desc: "Deploys live pods in your local cluster and runs 1x–3x traffic surges to measure actual p95 latency, errors, and HPA scaling.",
    icon: "science",
  },
  {
    title: "Automated FinOps & Security Shield",
    desc: "Enforces non-root UID 10001, resource ceilings, and budget caps with a 0–100 readiness score and 1-click AI auto-remediation.",
    icon: "verified_user",
  },
  {
    title: "Dry-Run Verified & Carbon-Aware Export",
    desc: "Runs kubectl --dry-run=server, scans secrets, switches to low-carbon GreenOps regions, and packages Helm + CI + Release Certificate.",
    icon: "eco",
  },
];

const FEATURE_DECK = [
  {
    slide: "01",
    tag: "Intelligent Sizing",
    title: "AI Cloud Advisor & What-If Engine",
    summary:
      "Automatically detects your stack (FastAPI, Node, Next.js, Go, Postgres, Redis), grounds recommendations via RAG, and generates Cost-First, Balanced, and Performance plans.",
    bullets: [
      "Live What-If sliders for RPS, CPU, RAM & replica bounds",
      "Transparent monthly cost & savings breakdown across AWS, GCP, Azure",
      "Plain-English trade-off explanations for every sizing decision",
    ],
    icon: "insights",
    tone: "primary" as const,
  },
  {
    slide: "02",
    tag: "Live Cluster Proof",
    title: "Real Kubernetes Sandbox & A/B Duel",
    summary:
      "Stop guessing from spreadsheets. CloudCure builds and runs your Workload Twin inside real Kubernetes pods and compares Tuned vs. Unoptimized Baseline side-by-side.",
    bullets: [
      "Steady, Ramp & 1x–3x Burst traffic profiles inside K8s",
      "Measures p50/p95/p99 latency, error rate & OOM stability",
      "Auto-rollback protection if SLA ceiling (250ms) is breached",
    ],
    icon: "science",
    tone: "secondary" as const,
  },
  {
    slide: "03",
    tag: "Policy & Hardening",
    title: "FinOps & Security Guardrails",
    summary:
      "Every plan is scored 0–100 against production FinOps and Kubernetes security policies before a single YAML file leaves your machine.",
    bullets: [
      "Detects root containers, missing probes & unbounded memory",
      "Enforces monthly budget ceilings and HPA scale limits",
      "1-click AI Copilot auto-fix resolves violations cleanly",
    ],
    icon: "policy",
    tone: "primary" as const,
  },
  {
    slide: "04",
    tag: "Visual Topology",
    title: "n8n-Style Architecture Flow Studio",
    summary:
      "Inspect your entire live system flow in a full-width interactive canvas — from Traffic Input and K8s Service to App Pods, Dependencies, and Execution Verdict.",
    bullets: [
      "Inspect HPA Auto-Scaler & FinOps Security Shield policies",
      "Click any node to view live pod CPU/RAM & related YAML files",
      "Re-run burst simulations directly from the architecture view",
    ],
    icon: "account_tree",
    tone: "secondary" as const,
  },
  {
    slide: "05",
    tag: "Release & GreenOps",
    title: "Validate, GreenOps & Production Export",
    summary:
      "Ship with confidence. CloudCure validates manifests against the live Kubernetes API server, optimizes for lower-carbon regions, and exports a complete release bundle.",
    bullets: [
      "Live kubectl server dry-run, Dockerfile & secret leak scan",
      "Optional GreenOps Carbon & Region Switcher (-94% CO₂)",
      "Exports hardened YAML, Helm chart, GitHub Actions CI & Certificate",
    ],
    icon: "verified",
    tone: "primary" as const,
  },
];

const COMPARISON_ROWS = [
  {
    dimension: "Resource Sizing",
    before: "Manual guesswork or static rules of thumb",
    after: "Stack-aware AI plans + What-If RPS/CPU/RAM tuning",
  },
  {
    dimension: "Pre-Prod Validation",
    before: "Hoping YAML works when deployed to staging/prod",
    after: "Live Kubernetes pod burst tests (1x–3x) & A/B Duel",
  },
  {
    dimension: "Security & FinOps",
    before: "Root containers, missing limits, surprise cloud bills",
    after: "100/100 Guardrail Score with 1-click AI remediation",
  },
  {
    dimension: "System Visibility",
    before: "Disconnected YAML files & terminal logs",
    after: "Interactive n8n-style Architecture Flow Studio",
  },
  {
    dimension: "Sustainability & Handoff",
    before: "Carbon-blind regions & manual CI setup",
    after: "GreenOps region switcher + Helm, GitHub Actions & Release Cert",
  },
];

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "Import Codebase",
    desc: "Upload a repo ZIP, paste a Git URL, or pick a workload template for instant stack detection.",
  },
  {
    step: "02",
    title: "Tune & Guardrail",
    desc: "Compare Cost, Balanced, and Performance plans while enforcing FinOps and non-root security rules.",
  },
  {
    step: "03",
    title: "Prove in K8s Sandbox",
    desc: "Launch real pods in Docker Desktop / kind, run 2x–3x burst tests, and inspect the live flow map.",
  },
  {
    step: "04",
    title: "Dry-Run & Export",
    desc: "Pass live K8s API schema checks, enable GreenOps, and export Helm, CI workflows, and a release certificate.",
  },
];

export default function HomePage() {
  return (
    <div className="min-h-screen bg-surface text-on-surface flex flex-col">
      {/* Sticky Top Navbar */}
      <header className="sticky top-0 z-40 bg-surface-container-lowest/90 backdrop-blur-md border-b border-outline-variant/80">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group shrink-0">
            <div className="w-9 h-9 rounded-xl bg-surface-container-low border border-outline-variant/80 flex items-center justify-center p-1 overflow-hidden shadow-sm">
              <img
                src="/logo.png"
                alt="CloudCure logo"
                className="w-full h-full object-contain"
              />
            </div>
            <div className="leading-tight">
              <span className="font-headline text-lg font-bold tracking-tight text-on-surface block group-hover:text-primary transition-colors">
                CloudCure
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-on-surface-variant block">
                AIOS Cloud Optimizer
              </span>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-on-surface-variant">
            <a href="#why-cloudcure" className="hover:text-on-surface transition-colors">
              Why CloudCure
            </a>
            <a href="#feature-deck" className="hover:text-on-surface transition-colors">
              Feature Deck
            </a>
            <a href="#ai-ops-agent" className="hover:text-on-surface transition-colors">
              AI Ops-Agent
            </a>
            <a href="#comparison" className="hover:text-on-surface transition-colors">
              Comparison
            </a>
            <a href="#workflow" className="hover:text-on-surface transition-colors">
              Workflow
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <Link
              href="/import"
              className="hidden sm:inline-flex items-center px-3.5 py-2 rounded-lg text-sm font-medium text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors"
            >
              Import Project
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-on-primary text-sm font-medium shadow-sm hover:bg-primary-container transition-colors"
            >
              Open Dashboard
              <span className="material-symbols-outlined text-[16px]">
                arrow_forward
              </span>
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section with React Bits GradientWaves Background */}
        <section className="relative overflow-hidden pt-12 pb-16 sm:pt-16 sm:pb-20 border-b border-outline-variant/60">
          <div className="absolute inset-0">
            <GradientWaves
              horizonColor="#dd1548"
              waveColor="#ededed"
              crestColor="#FFFFFF"
              backgroundColor="transparent"
              speed={0.4}
              amplitude={2.5}
              relief={1}
              lightAngle={120}
              mouseInteraction
              swellOnClick
              opacity={0.9}
            />
          </div>

          <div className="relative z-10 max-w-6xl mx-auto px-5 sm:px-8 text-center">
            <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-surface-container-lowest/90 backdrop-blur-sm border border-outline-variant shadow-sm mb-5">
              <span className="w-2 h-2 rounded-full bg-secondary animate-pulse" />
              <span className="font-mono text-xs text-on-surface-variant">
                CloudCure · K8s Sandbox &amp; FinOps
              </span>
            </div>

            <h1 className="font-headline text-4xl sm:text-5xl md:text-6xl font-bold tracking-tight text-on-surface max-w-3xl mx-auto leading-[1.08]">
              Rightsize &amp; Prove Cloud Workloads with{" "}
              <span className="text-primary">CloudCure</span>
            </h1>

            <p className="mt-4 text-base sm:text-lg text-on-surface-variant max-w-xl mx-auto leading-relaxed">
              Stress-test real Kubernetes pods, enforce FinOps guardrails, and export
              verified Helm &amp; CI bundles.
            </p>

            {/* Dual CTA */}
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary text-on-primary font-medium text-sm sm:text-base shadow-md hover:bg-primary-container transition-all"
              >
                <span className="material-symbols-outlined text-[18px]">
                  rocket_launch
                </span>
                Launch CloudCure Workspace
              </Link>
              <Link
                href="/import"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-surface-container-lowest/95 text-on-surface border border-outline-variant font-medium text-sm sm:text-base hover:bg-surface-container-low transition-all shadow-sm"
              >
                <span className="material-symbols-outlined text-[18px]">
                  upload_file
                </span>
                Import Repo / ZIP
              </Link>
            </div>

            {/* Animated & Interactive 3-Pane Workspace Preview */}
            <AnimatedHeroDashboard />
          </div>
        </section>

        {/* Ecosystem Strip */}
        <section className="py-10 bg-surface-container-lowest border-b border-outline-variant/60">
          <div className="max-w-6xl mx-auto px-5 sm:px-8 text-center">
            <p className="text-xs font-mono uppercase tracking-widest text-on-surface-variant mb-6">
              Engineered for modern cloud-native &amp; Kubernetes stacks
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-8 gap-4 items-center">
              {ECOSYSTEM.map((item) => (
                <div
                  key={item.name}
                  className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-surface border border-outline-variant/60 text-xs font-medium text-on-surface-variant hover:border-primary/40 hover:text-on-surface transition-colors"
                >
                  <span className="material-symbols-outlined text-[16px] text-primary">
                    {item.icon}
                  </span>
                  <span className="truncate">{item.name}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* PPT Slide 01: Why We Need CloudCure (Problem vs. Solution) */}
        <section id="why-cloudcure" className="py-16 sm:py-24 border-b border-outline-variant/60">
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-10">
              <div>
                <span className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-primary">
                  <span className="px-2 py-0.5 rounded bg-primary/10 text-primary font-semibold">
                    SLIDE 01
                  </span>
                  Why CloudCure Exists
                </span>
                <h2 className="mt-2 font-headline text-3xl sm:text-4xl font-bold text-on-surface">
                  The Gap Between Writing Code and Running Safely in Cloud
                </h2>
              </div>
              <p className="text-sm text-on-surface-variant max-w-md">
                Developers ship faster than ever, yet cloud sizing and Kubernetes reliability
                still rely on trial-and-error in production.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Problem Card */}
              <div className="rounded-3xl bg-surface-container-lowest border border-primary/25 p-7 sm:p-8 shadow-sm">
                <div className="flex items-center justify-between mb-6">
                  <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary font-mono text-xs font-semibold">
                    <span className="material-symbols-outlined text-[15px]">
                      error_outline
                    </span>
                    THE PROBLEM TODAY
                  </span>
                  <span className="font-mono text-xs text-on-surface-variant">
                    Without CloudCure
                  </span>
                </div>

                <div className="space-y-4">
                  {PAIN_POINTS.map((p) => (
                    <div
                      key={p.title}
                      className="flex items-start gap-3.5 p-4 rounded-2xl bg-surface border border-outline-variant/70"
                    >
                      <div className="w-9 h-9 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
                        <span className="material-symbols-outlined text-[19px]">
                          {p.icon}
                        </span>
                      </div>
                      <div>
                        <h3 className="font-headline text-base font-semibold text-on-surface">
                          {p.title}
                        </h3>
                        <p className="mt-1 text-xs sm:text-sm text-on-surface-variant leading-relaxed">
                          {p.desc}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Solution Card */}
              <div className="rounded-3xl bg-surface-container-lowest border border-secondary/35 p-7 sm:p-8 shadow-sm">
                <div className="flex items-center justify-between mb-6">
                  <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-secondary-container/60 text-secondary font-mono text-xs font-semibold">
                    <span className="material-symbols-outlined text-[15px]">
                      check_circle
                    </span>
                    THE CLOUDCURE CURE
                  </span>
                  <span className="font-mono text-xs text-secondary font-medium">
                    Verified Before Prod
                  </span>
                </div>

                <div className="space-y-4">
                  {CLOUDCURE_SOLUTIONS.map((s) => (
                    <div
                      key={s.title}
                      className="flex items-start gap-3.5 p-4 rounded-2xl bg-surface border border-outline-variant/70"
                    >
                      <div className="w-9 h-9 rounded-xl bg-secondary-container/60 text-secondary flex items-center justify-center shrink-0">
                        <span className="material-symbols-outlined text-[19px]">
                          {s.icon}
                        </span>
                      </div>
                      <div>
                        <h3 className="font-headline text-base font-semibold text-on-surface">
                          {s.title}
                        </h3>
                        <p className="mt-1 text-xs sm:text-sm text-on-surface-variant leading-relaxed">
                          {s.desc}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* PPT Slide 02: Complete Platform Feature Deck */}
        <section
          id="feature-deck"
          className="py-16 sm:py-24 bg-surface-container-lowest border-b border-outline-variant/60"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="text-center max-w-2xl mx-auto mb-12">
              <span className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-secondary">
                <span className="px-2 py-0.5 rounded bg-secondary-container/60 text-secondary font-semibold">
                  SLIDE 02
                </span>
                Platform Architecture &amp; Capabilities
              </span>
              <h2 className="mt-2 font-headline text-3xl sm:text-4xl font-bold text-on-surface">
                Every Stage of Cloud Optimization, Explained
              </h2>
              <p className="mt-3 text-sm sm:text-base text-on-surface-variant">
                Five integrated modules work together as one continuous pipeline from source
                code analysis to production release.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {FEATURE_DECK.map((feat) => {
                const isPrimary = feat.tone === "primary";
                return (
                  <div
                    key={feat.slide}
                    className="rounded-3xl bg-surface border border-outline-variant/80 p-6 sm:p-7 flex flex-col justify-between hover:border-primary/40 hover:shadow-md transition-all"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-5">
                        <div
                          className={`w-11 h-11 rounded-2xl flex items-center justify-center ${
                            isPrimary
                              ? "bg-primary/10 text-primary"
                              : "bg-secondary-container/60 text-secondary"
                          }`}
                        >
                          <span className="material-symbols-outlined text-[22px]">
                            {feat.icon}
                          </span>
                        </div>
                        <span className="font-mono text-xs px-2.5 py-1 rounded-full bg-surface-container-lowest border border-outline-variant text-on-surface-variant">
                          Slide {feat.slide} · {feat.tag}
                        </span>
                      </div>

                      <h3 className="font-headline text-xl font-bold text-on-surface">
                        {feat.title}
                      </h3>
                      <p className="mt-2.5 text-sm text-on-surface-variant leading-relaxed">
                        {feat.summary}
                      </p>
                    </div>

                    <ul className="mt-5 pt-4 border-t border-outline-variant/60 space-y-2">
                      {feat.bullets.map((b) => (
                        <li
                          key={b}
                          className="flex items-start gap-2 text-xs text-on-surface"
                        >
                          <span
                            className={`material-symbols-outlined text-[15px] mt-0.5 shrink-0 ${
                              isPrimary ? "text-primary" : "text-secondary"
                            }`}
                          >
                            check_circle
                          </span>
                          <span>{b}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}

              {/* 6th Card: Animated Live Demo Entry Card */}
              <div
                className="relative overflow-hidden rounded-3xl text-white p-6 sm:p-7 flex flex-col justify-between shadow-lg"
                style={{
                  background:
                    "linear-gradient(135deg, #95002A 0%, #BE123C 55%, #006A63 100%)",
                }}
              >
                {/* Animated Ambient Glows */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -top-16 -right-16 h-48 w-48 rounded-full bg-white/15 blur-2xl animate-aurora-slow"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -bottom-16 -left-16 h-48 w-48 rounded-full bg-secondary-container/25 blur-2xl animate-aurora-reverse"
                />

                <div className="relative z-10">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/15 backdrop-blur-sm font-mono text-xs text-white">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-secondary-container opacity-75" />
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-secondary-container" />
                    </span>
                    Interactive Workspace
                  </span>
                  <h3 className="mt-4 font-headline text-2xl font-bold text-white">
                    See All 5 Modules Running Live
                  </h3>
                  <p className="mt-2 text-sm text-white/85 leading-relaxed">
                    Inspect projects, run real Kubernetes burst tests, or open the
                    full-screen Architecture Flow Studio.
                  </p>

                  {/* Animated Mini Live Pipeline Strip */}
                  <div className="mt-5 rounded-2xl bg-black/20 border border-white/15 p-3.5 backdrop-blur-sm">
                    <div className="flex items-center justify-between text-[10px] font-mono text-white/75 mb-2.5">
                      <span>LIVE PIPELINE TELEMETRY</span>
                      <span className="text-secondary-container">100/100 PASS</span>
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      {[
                        { icon: "insights", label: "Advisor", delay: "0s" },
                        { icon: "science", label: "Sandbox", delay: "0.3s" },
                        { icon: "policy", label: "Shield", delay: "0.6s" },
                        { icon: "account_tree", label: "Flow", delay: "0.9s" },
                        { icon: "verified", label: "Export", delay: "1.2s" },
                      ].map((node, i) => (
                        <div key={node.label} className="flex items-center flex-1 last:flex-none">
                          <div className="flex flex-col items-center gap-1">
                            <div
                              className="w-8 h-8 rounded-lg bg-white/15 border border-white/25 flex items-center justify-center animate-pulse"
                              style={{ animationDelay: node.delay }}
                            >
                              <span className="material-symbols-outlined text-[15px] text-white">
                                {node.icon}
                              </span>
                            </div>
                            <span className="text-[9px] font-mono text-white/80">
                              {node.label}
                            </span>
                          </div>
                          {i < 4 && (
                            <div className="flex-1 h-0.5 mx-1 mb-4 bg-white/20 overflow-hidden rounded-full">
                              <div
                                className="h-full w-full bg-secondary-container animate-pulse"
                                style={{ animationDelay: node.delay }}
                              />
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="relative z-10 mt-6 flex flex-col gap-2.5">
                  <Link
                    href="/dashboard"
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white text-primary font-semibold text-sm hover:bg-surface-container-low transition-colors shadow-sm"
                  >
                    Open Live Dashboard
                    <span className="material-symbols-outlined text-[17px]">
                      arrow_forward
                    </span>
                  </Link>
                  <Link
                    href="/architecture"
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/10 text-white border border-white/25 font-medium text-sm hover:bg-white/20 transition-colors"
                  >
                    Open Architecture Studio
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* PPT Slide 03: Actionable AI Ops-Agent Deep Dive */}
        <section id="ai-ops-agent" className="py-16 sm:py-24">
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="rounded-3xl bg-surface-container-lowest border border-outline-variant p-8 sm:p-12 shadow-sm grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
              <div className="lg:col-span-7 space-y-5">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary text-xs font-mono font-medium">
                  <span className="material-symbols-outlined text-[15px]">
                    smart_toy
                  </span>
                  SLIDE 03 · ACTIONABLE AI OPS-AGENT
                </div>
                <h2 className="font-headline text-3xl sm:text-4xl font-bold text-on-surface leading-tight">
                  Ship <span className="text-primary">10x safer</span> than guesswork
                  sizing
                </h2>
                <p className="text-on-surface-variant text-base leading-relaxed">
                  Instead of generic chat responses, CloudCure’s AI Ops-Agent executes real
                  actions: trigger 2.5x Kubernetes burst tests, apply FinOps &amp;
                  security fixes automatically, and explain every CPU, RAM, and cost
                  trade-off in plain English.
                </p>
                <div className="pt-2 flex flex-wrap gap-3">
                  <Link
                    href="/dashboard"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-primary text-on-primary text-sm font-medium hover:bg-primary-container transition-colors"
                  >
                    Try AI Ops-Agent
                    <span className="material-symbols-outlined text-[16px]">
                      arrow_forward
                    </span>
                  </Link>
                  <Link
                    href="/architecture"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border border-outline-variant text-sm font-medium text-on-surface hover:bg-surface-container-low transition-colors"
                  >
                    Open Flow Studio
                  </Link>
                </div>
              </div>

              {/* Capability Tags */}
              <div className="lg:col-span-5 grid grid-cols-2 gap-3">
                {[
                  { label: "2.5x Burst Simulation", icon: "speed", color: "text-primary" },
                  { label: "FinOps Auto-Fix", icon: "shield", color: "text-secondary" },
                  { label: "Budget Cap Solver", icon: "savings", color: "text-primary" },
                  { label: "OOM Root-Cause", icon: "memory", color: "text-secondary" },
                  { label: "HPA Policy Tuning", icon: "tune", color: "text-primary" },
                  { label: "K8s Dry-Run Check", icon: "verified", color: "text-secondary" },
                ].map((tag) => (
                  <div
                    key={tag.label}
                    className="rounded-2xl bg-surface border border-outline-variant/80 p-4 flex items-center gap-3"
                  >
                    <span className={`material-symbols-outlined text-[20px] ${tag.color}`}>
                      {tag.icon}
                    </span>
                    <span className="text-xs font-medium text-on-surface">
                      {tag.label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* PPT Slide 04: Before vs After Comparison Matrix */}
        <section
          id="comparison"
          className="py-16 sm:py-24 bg-surface-container-lowest border-y border-outline-variant/60"
        >
          <div className="max-w-5xl mx-auto px-5 sm:px-8">
            <div className="text-center max-w-2xl mx-auto mb-10">
              <span className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-primary">
                <span className="px-2 py-0.5 rounded bg-primary/10 text-primary font-semibold">
                  SLIDE 04
                </span>
                Impact Comparison
              </span>
              <h2 className="mt-2 font-headline text-3xl sm:text-4xl font-bold text-on-surface">
                Manual Guesswork vs. CloudCure Verified
              </h2>
            </div>

            <div className="rounded-3xl border border-outline-variant overflow-hidden bg-surface shadow-sm">
              <div className="grid grid-cols-1 md:grid-cols-12 bg-surface-container-low border-b border-outline-variant px-6 py-4 text-xs font-mono uppercase tracking-wider text-on-surface-variant">
                <div className="md:col-span-3">Capability</div>
                <div className="md:col-span-4 text-primary">Traditional / Manual</div>
                <div className="md:col-span-5 text-secondary">With CloudCure</div>
              </div>
              <div className="divide-y divide-outline-variant/70">
                {COMPARISON_ROWS.map((row) => (
                  <div
                    key={row.dimension}
                    className="grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 px-6 py-4 text-sm items-center bg-surface-container-lowest"
                  >
                    <div className="md:col-span-3 font-headline font-semibold text-on-surface">
                      {row.dimension}
                    </div>
                    <div className="md:col-span-4 text-on-surface-variant text-xs sm:text-sm flex items-start gap-2">
                      <span className="material-symbols-outlined text-[16px] text-primary mt-0.5 shrink-0">
                        close
                      </span>
                      <span>{row.before}</span>
                    </div>
                    <div className="md:col-span-5 text-on-surface font-medium text-xs sm:text-sm flex items-start gap-2">
                      <span className="material-symbols-outlined text-[16px] text-secondary mt-0.5 shrink-0">
                        check_circle
                      </span>
                      <span>{row.after}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* PPT Slide 05: Bento Metrics & 4-Step Workflow */}
        <section id="workflow" className="py-16 sm:py-24">
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-5 mb-16">
              {[
                {
                  metric: "4 Stages",
                  label: "End-to-End Pipeline",
                  sub: "Advisor → Sandbox → Guardrails → Export",
                  accent: "text-primary",
                },
                {
                  metric: "8 Checks",
                  label: "Security & Drift Gates",
                  sub: "Dockerfile, secrets, probes, non-root UID",
                  accent: "text-secondary",
                },
                {
                  metric: "Live K8s",
                  label: "Real Pod Execution",
                  sub: "Measured p95 latency & HPA pod scaling",
                  accent: "text-primary",
                },
                {
                  metric: "1-Click",
                  label: "Production Export",
                  sub: "Helm chart, GitHub CI & Release Certificate",
                  accent: "text-secondary",
                },
              ].map((m) => (
                <div
                  key={m.label}
                  className="rounded-3xl bg-surface-container-lowest border border-outline-variant p-6 text-center shadow-sm"
                >
                  <p className={`font-headline text-3xl sm:text-4xl font-bold ${m.accent}`}>
                    {m.metric}
                  </p>
                  <p className="mt-2 font-headline text-sm font-semibold text-on-surface">
                    {m.label}
                  </p>
                  <p className="mt-1 text-xs text-on-surface-variant">{m.sub}</p>
                </div>
              ))}
            </div>

            <div className="text-center max-w-2xl mx-auto mb-10">
              <span className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-secondary">
                <span className="px-2 py-0.5 rounded bg-secondary-container/60 text-secondary font-semibold">
                  SLIDE 05
                </span>
                How It Works
              </span>
              <h2 className="mt-2 font-headline text-3xl sm:text-4xl font-bold text-on-surface">
                From source repo to dry-run verified Helm bundle in 4 steps
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {WORKFLOW_STEPS.map((w) => (
                <div
                  key={w.step}
                  className="rounded-2xl bg-surface-container-lowest border border-outline-variant p-6 space-y-3"
                >
                  <span className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-primary/10 text-primary font-mono text-sm font-semibold">
                    {w.step}
                  </span>
                  <h3 className="font-headline text-lg font-semibold text-on-surface">
                    {w.title}
                  </h3>
                  <p className="text-sm text-on-surface-variant leading-relaxed">
                    {w.desc}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Bottom CTA Banner */}
        <section className="py-16 sm:py-20 bg-surface-container-lowest border-t border-outline-variant/60">
          <div className="max-w-5xl mx-auto px-5 sm:px-8">
            <div
              className="rounded-3xl p-8 sm:p-14 text-center text-white shadow-xl"
              style={{
                background:
                  "linear-gradient(135deg, #95002A 0%, #BE123C 55%, #006A63 100%)",
              }}
            >
              <h2 className="font-headline text-3xl sm:text-4xl font-bold max-w-2xl mx-auto">
                Ready to rightsize, stress-test &amp; harden your next deployment?
              </h2>
              <p className="mt-3 text-sm sm:text-base text-white/85 max-w-xl mx-auto">
                Open CloudCure’s workspace to inspect your project, run a real Kubernetes
                sandbox test, and export a verified release bundle.
              </p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3.5">
                <Link
                  href="/dashboard"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-white text-primary font-semibold text-sm shadow hover:bg-surface-container-low transition-colors"
                >
                  Open CloudCure Dashboard
                  <span className="material-symbols-outlined text-[17px]">
                    arrow_forward
                  </span>
                </Link>
                <Link
                  href="/import"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-white/15 text-white border border-white/30 font-medium text-sm hover:bg-white/25 transition-colors"
                >
                  Import New Project
                </Link>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-outline-variant bg-surface-container-lowest py-8">
        <div className="max-w-7xl mx-auto px-5 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-on-surface-variant">
          <div className="flex items-center gap-2.5">
            <img
              src="/logo.png"
              alt="CloudCure logo"
              className="w-6 h-6 object-contain"
            />
            <span>CloudCure · AIOS Cloud Resource Optimizer</span>
          </div>
          <div className="flex items-center gap-6">
            <Link href="/dashboard" className="hover:text-on-surface transition-colors">
              Dashboard
            </Link>
            <Link href="/architecture" className="hover:text-on-surface transition-colors">
              Architecture Studio
            </Link>
            <Link href="/import" className="hover:text-on-surface transition-colors">
              Import Project
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
