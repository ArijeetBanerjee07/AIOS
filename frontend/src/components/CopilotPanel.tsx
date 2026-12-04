"use client";

import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import { normalizeImportedCard } from "@/lib/simulator";
import type {
  AdvisorAnalyzeResponse,
  CopilotActionCard,
  FinopsReportResponse,
  OptimizationPlan,
  ProjectRecord,
} from "@/lib/types";

interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

interface ParsedPlanCard {
  tier?: string;
  monthly_cost_usd?: number;
  vcpu?: number;
  ram_gb?: number;
  replicas?: string;
  max_rps?: number;
  est_p95_ms?: number;
  cloud_sku?: string;
  status?: string;
  reason?: string;
}

interface CopilotPanelProps {
  project: ProjectRecord | null;
  analysis: AdvisorAnalyzeResponse | null;
  selectedPlan: OptimizationPlan | null;
  multiplier: number;
  budgetCap: number;
  finopsReport?: FinopsReportResponse | null;
  onImportPlan: (plan: OptimizationPlan) => void;
  onExecuteAction?: (action: CopilotActionCard) => Promise<void> | void;
  queuedPrompt?: { id: number; text: string } | null;
  pushedNotification?: { id: number; content: string } | null;
  customClassName?: string;
}

function splitMessageAndPlanCards(content: string): {
  markdown: string;
  cards: ParsedPlanCard[];
  actions: CopilotActionCard[];
} {
  const cards: ParsedPlanCard[] = [];
  const actions: CopilotActionCard[] = [];
  const planRegex = /```plan-card\s*([\s\S]*?)```/g;
  const actionRegex = /```action-card\s*([\s\S]*?)```/g;
  const markdown = content
    .replace(planRegex, (_full, jsonText) => {
      try {
        const parsed = JSON.parse(jsonText.trim());
        if (parsed && typeof parsed === "object") {
          cards.push(parsed as ParsedPlanCard);
        }
      } catch {
        // Ignore partial JSON during streaming
      }
      return "";
    })
    .replace(actionRegex, (_full, jsonText) => {
      try {
        const parsed = JSON.parse(jsonText.trim());
        if (parsed && typeof parsed === "object" && parsed.action) {
          actions.push(parsed as CopilotActionCard);
        }
      } catch {
        // Ignore partial JSON during streaming
      }
      return "";
    })
    .trim();
  return { markdown, cards, actions };
}

export function CopilotPanel({
  project,
  analysis,
  selectedPlan,
  multiplier,
  budgetCap,
  finopsReport,
  onImportPlan,
  onExecuteAction,
  queuedPrompt,
  pushedNotification,
  customClassName,
}: CopilotPanelProps) {
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [importedKey, setImportedKey] = useState<string | null>(null);
  const [executedActionKeys, setExecutedActionKeys] = useState<Record<string, boolean>>({});
  const [runningActionKey, setRunningActionKey] = useState<string | null>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const lastQueuedIdRef = useRef<number | null>(null);
  const lastPushIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    if (pushedNotification && pushedNotification.id !== lastPushIdRef.current) {
      lastPushIdRef.current = pushedNotification.id;
      setMessages((prev) => [
        ...prev,
        {
          id: `sys-${pushedNotification.id}`,
          role: "assistant",
          content: pushedNotification.content,
        },
      ]);
    }
  }, [pushedNotification]);

  useEffect(() => {
    if (queuedPrompt && queuedPrompt.id !== lastQueuedIdRef.current && !streaming) {
      lastQueuedIdRef.current = queuedPrompt.id;
      void sendQuestion(queuedPrompt.text);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuedPrompt]);

  const buildContext = () => {
    if (!project) return "No project currently selected.";
    const parts = [
      `Project: ${project.name} (id: ${project.id})`,
      `Description: ${project.description || "N/A"}`,
      `Source URL: ${project.project_url || "N/A"} | Docker: ${project.docker_image || "N/A"}`,
    ];
    if (project.context_data?.architecture_summary) {
      parts.push(`Codebase Summary:\n${project.context_data.architecture_summary}`);
    }
    if (analysis) {
      const simRps = Math.round(analysis.base_rps * multiplier);
      parts.push(
        `Live Simulation State:\n` +
          `- Base Expected RPS: ${analysis.base_rps} RPS\n` +
          `- What-If Surge Multiplier: ${multiplier.toFixed(1)}x => Simulated Load: ${simRps} RPS\n` +
          `- Monthly Budget Cap: $${budgetCap}/mo\n` +
          `- SLA Latency Limit: p95 < ${analysis.sla_target_ms}ms\n` +
          `- Currently Selected Plan in What-If Simulator: ${selectedPlan ? `${selectedPlan.tier} ($${selectedPlan.estimated_monthly_cost_usd}/mo, ${selectedPlan.min_replicas}-${selectedPlan.max_replicas} pods, Max ${selectedPlan.max_supported_rps} RPS)` : "None"}`
      );
      parts.push(
        "Fixed Cloud Plans:\n" +
          analysis.plans
            .map(
              (p) =>
                `- ${p.tier} [${p.status_label}]: $${p.estimated_monthly_cost_usd}/mo, ` +
                `${(p.cpu_millicores / 1000).toFixed(2)} vCPU, ${(p.memory_mb / 1024).toFixed(2)} GiB RAM, ` +
                `${p.min_replicas}-${p.max_replicas} pods, max capacity ${p.max_supported_rps} RPS, ` +
                `est p95 ${p.estimated_p95_latency_ms}ms (${p.sla_risk} Risk), SKU: ${p.cloud_sku}` +
                (p.rejection_reason ? ` | Note: ${p.rejection_reason}` : "")
            )
            .join("\n")
      );
    }
    if (finopsReport) {
      const rs = finopsReport.rightsizing;
      const prev = finopsReport.previous_plan;
      const passing = finopsReport.guardrails.filter((g) => g.passed).map((g) => g.rule);
      const failing = finopsReport.guardrails.filter((g) => !g.passed).map((g) => `${g.rule} (${g.detail})`);
      const bestVm = finopsReport.node_options.find((n) => n.recommended) || finopsReport.node_options[0];
      parts.push(
        `FinOps & Production Safety State:\n` +
          `- Active Plan: ${finopsReport.plan_tier} (${finopsReport.cloud_provider.toUpperCase()})\n` +
          (prev
            ? `- Previous Setup (${prev.source_label}): ${prev.cpu_millicores}m CPU, ${prev.memory_mb}Mi RAM, ${prev.min_replicas}-${prev.max_replicas} pods, $${prev.monthly_cost_usd.toFixed(2)}/mo\n`
            : "") +
          `- Current Pod Spec: ${rs.current_cpu_millicores}m CPU, ${rs.current_memory_mb}Mi RAM, ${rs.current_min_replicas}-${rs.current_max_replicas} pods, $${rs.current_monthly_cost_usd.toFixed(2)}/mo\n` +
          (rs.has_sandbox_telemetry
            ? `- Latest Sandbox Usage: ${rs.measured_cpu_pct}% CPU, ${rs.measured_ram_mb}Mi RAM, ${rs.measured_p95_ms}ms p95 | Suggested Target: ${rs.recommended_cpu_millicores}m CPU, ${rs.recommended_memory_mb}Mi RAM ($${rs.recommended_monthly_cost_usd.toFixed(2)}/mo)\n`
            : "- Latest Sandbox Usage: Not tested yet\n") +
          (bestVm
            ? `- Recommended Cloud VM Fit: ${bestVm.sku_name} (${bestVm.nodes_needed_min}-${bestVm.nodes_needed_peak} servers, $${bestVm.total_monthly_cost_min_usd.toFixed(2)}/mo min, CPU fill ${bestVm.cpu_pack_pct}%)\n`
            : "") +
          `- Unit Cost: $${finopsReport.unit_economics.plan_cost_per_million_usd.toFixed(3)} per 1M requests (${finopsReport.unit_economics.monthly_requests_millions}M req/mo)\n` +
          `- Production Readiness Score: ${finopsReport.readiness_score}/100 (Bundle hardened: ${finopsReport.hardened ? "Yes" : "Partial/No"})\n` +
          `- Passing Checks: ${passing.join(", ") || "None"}\n` +
          `- Remaining Fixes Needed: ${failing.join(" | ") || "None — all checks passed"}\n` +
          (finopsReport.ai_review
            ? `- FinOps AI Verdict: ${finopsReport.ai_review.verdict_badge} — ${finopsReport.ai_review.headline} | Tuning advice: ${finopsReport.ai_review.spec_explanation}\n`
            : `- FinOps Tuning Advice: ${rs.summary}\n`) +
          `- KEDA Scale-to-Zero: ${finopsReport.keda.enabled ? "Enabled" : "Disabled"} (~$${finopsReport.keda.keda_offpeak_monthly_usd.toFixed(0)}/mo off-peak)`
      );
    }
    return parts.join("\n\n");
  };

  const sendQuestion = async (questionText: string) => {
    const q = questionText.trim();
    if (!q || streaming) return;

    const userMsg: CopilotMessage = { id: `u-${Date.now()}`, role: "user", content: q };
    const assistantId = `a-${Date.now()}`;
    const assistantPlaceholder: CopilotMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
    };

    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
    setInput("");
    setStreaming(true);

    try {
      const resp = await fetch(apiUrl("/api/v1/rag/stream"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          top_k: 4,
          project_context: buildContext(),
        }),
      });

      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let accumulated = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() || "";

        for (const ev of events) {
          const line = ev.trim();
          if (line.startsWith("data: ")) {
            const payload = line.slice(6);
            if (payload === "[DONE]") break;
            try {
              const parsed = JSON.parse(payload);
              if (parsed.text) {
                accumulated += parsed.text;
                setMessages((prev) =>
                  prev.map((m) => (m.id === assistantId ? { ...m, content: accumulated } : m))
                );
              }
            } catch {
              // ignore partial SSE chunks
            }
          }
        }
      }
    } catch {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? { ...m, content: "Unable to reach the backend AI service on port 8000." }
            : m
        )
      );
    } finally {
      setStreaming(false);
    }
  };

  const quickChips = [
    `Fit under $${Math.round(budgetCap)} budget?`,
    "Fix security & open architecture flow",
    "Run 2x burst sandbox test",
  ];

  const containerClass = expanded
    ? "fixed inset-4 z-50 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md shadow-2xl"
    : customClassName ||
      "lg:col-span-4 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm lg:sticky lg:top-[70px] lg:h-[calc(100vh-92px)]";

  return (
    <aside className={containerClass}>
      <header className="flex items-center justify-between pb-gutter-sm border-b border-outline-variant shrink-0">
        <div className="flex items-center gap-gutter-xs">
          <span className="material-symbols-outlined text-title-lg text-primary" aria-hidden="true">
            smart_toy
          </span>
          <h2 className="font-headline text-title-lg text-on-surface">AI Copilot</h2>
          <InfoTooltip
            title="AI Copilot (Plan & Context Aware)"
            description="Knows your codebase, selected What-If plan, and budget cap. Ask for a custom plan (e.g., lower CPU/RAM or $30 cap) and click 'Import to What-If' on the generated card to test it."
          />
        </div>
        <div className="flex items-center gap-gutter-xs">
          {messages.length > 0 && (
            <button
              type="button"
              onClick={() => setMessages([])}
              className="px-2 py-0.5 rounded-sm text-body-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low"
              title="Clear chat"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex items-center justify-center p-1 rounded-sm text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low"
            title={expanded ? "Restore sidebar size" : "Expand chat"}
          >
            <span className="material-symbols-outlined text-title-md">
              {expanded ? "close_fullscreen" : "open_in_full"}
            </span>
          </button>
        </div>
      </header>

      {/* Active Context Pill */}
      {project && (
        <div className="flex items-center justify-between px-gutter-sm py-1.5 rounded bg-surface-container-low border border-outline-variant shrink-0">
          <span className="font-body text-body-sm text-on-surface-variant truncate">
            Testing: <strong className="text-on-surface">{selectedPlan?.tier || project.name}</strong>
          </span>
          <span className="font-mono text-[11px] text-secondary shrink-0">
            {analysis ? `${Math.round(analysis.base_rps * multiplier)} RPS • $${budgetCap}` : `${multiplier.toFixed(1)}x`}
          </span>
        </div>
      )}

      {/* Spacious Scrollable Chat Feed */}
      <div
        ref={feedRef}
        className="flex-1 min-h-[280px] overflow-y-auto flex flex-col gap-gutter-sm pr-1"
      >
        {messages.length === 0 && (
          <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-md flex flex-col gap-gutter-xs my-auto">
            <span className="font-body text-title-md text-on-surface">
              Ask about {project ? project.name : "your project"}
            </span>
            <p className="font-body text-body-sm text-on-surface-variant leading-relaxed">
              Ask about costs, scaling limits, or request a custom plan to import into What-If.
            </p>
          </div>
        )}

        {messages.map((m) => {
          const { markdown, cards, actions } =
            m.role === "assistant"
              ? splitMessageAndPlanCards(m.content)
              : { markdown: m.content, cards: [], actions: [] };

          return (
            <div
              key={m.id}
              className={`rounded p-gutter-sm border ${
                m.role === "user"
                  ? "bg-primary/5 border-primary/25 ml-6"
                  : "bg-surface-container-low border-outline-variant"
              }`}
            >
              <span
                className={`font-body text-label-sm block mb-1 ${
                  m.role === "user" ? "text-primary font-semibold" : "text-secondary font-semibold"
                }`}
              >
                {m.role === "user" ? "You" : "AI Advisor"}
              </span>

              {m.role === "user" ? (
                <p className="font-body text-body-md text-on-surface whitespace-pre-wrap">
                  {m.content}
                </p>
              ) : (
                <div className="flex flex-col gap-gutter-sm">
                  <div className="font-body text-body-md text-on-surface leading-relaxed space-y-2 [&>p]:m-0 [&>ul]:list-disc [&>ul]:pl-4 [&>ul]:space-y-1 [&>ol]:list-decimal [&>ol]:pl-4 [&>ol]:space-y-1 [&_strong]:font-semibold [&_strong]:text-on-surface [&_code]:font-mono [&_code]:text-[12px] [&_code]:bg-surface-container [&_code]:px-1 [&_code]:rounded-sm [&>h3]:font-headline [&>h3]:text-title-md [&>h3]:pt-1">
                    {markdown ? (
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{markdown}</ReactMarkdown>
                    ) : cards.length === 0 && actions.length === 0 ? (
                      <span className="text-on-surface-variant italic">
                        {streaming ? "Thinking..." : ""}
                      </span>
                    ) : null}
                  </div>

                  {/* Executable Ops-Agent Action Chips */}
                  {actions.length > 0 && onExecuteAction && (
                    <div className="flex flex-col gap-1.5 pt-1">
                      {actions.map((act, aIdx) => {
                        const aKey = `${m.id}-act-${aIdx}`;
                        const done = Boolean(executedActionKeys[aKey]);
                        const running = runningActionKey === aKey;
                        return (
                          <button
                            key={aKey}
                            type="button"
                            disabled={running}
                            onClick={async () => {
                              setRunningActionKey(aKey);
                              try {
                                await onExecuteAction(act);
                                setExecutedActionKeys((prev) => ({ ...prev, [aKey]: true }));
                              } finally {
                                setRunningActionKey(null);
                              }
                            }}
                            className={`w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-sm font-body text-label-md border transition-colors ${
                              done
                                ? "bg-emerald-700 text-white border-emerald-700"
                                : "bg-secondary text-white border-secondary hover:opacity-90"
                            }`}
                          >
                            <span className="material-symbols-outlined text-[15px]">
                              {done ? "check_circle" : "bolt"}
                            </span>
                            <span>
                              {running
                                ? "Executing..."
                                : done
                                ? `${act.label} ✓`
                                : act.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Structured Plan Cards returned by AI with Import to What-If button */}
                  {cards.map((card, idx) => {
                    const key = `${m.id}-${idx}`;
                    const isImported = importedKey === key;
                    return (
                      <div
                        key={key}
                        className="bg-surface-container-lowest border-2 border-secondary rounded p-gutter-sm flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-headline text-title-md text-on-surface">
                            {card.tier || "Suggested Plan"}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container font-body text-[11px]">
                            {card.status || "AI Suggestion"}
                          </span>
                        </div>

                        <div className="flex items-baseline justify-between">
                          <span className="font-headline text-headline-md font-mono text-on-surface">
                            ${card.monthly_cost_usd ?? "--"}/mo
                          </span>
                          <span className="font-mono text-[11px] text-secondary">
                            {card.cloud_sku || "Custom sizing"}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-1 pt-1 border-t border-outline-variant font-mono text-[11px] text-on-surface-variant">
                          <span>
                            {card.vcpu ?? "--"} vCPU • {card.ram_gb ?? "--"} GiB
                          </span>
                          <span>{card.replicas ?? "--"} pods</span>
                          <span>Max: {card.max_rps ?? "--"} RPS</span>
                          <span>p95: ~{card.est_p95_ms ?? "--"}ms</span>
                        </div>

                        {card.reason && (
                          <p className="font-body text-[11px] text-on-surface-variant pt-1 border-t border-outline-variant">
                            {card.reason}
                          </p>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            const normalized = normalizeImportedCard(card, budgetCap);
                            onImportPlan(normalized);
                            setImportedKey(key);
                          }}
                          className={`mt-1 w-full inline-flex items-center justify-center gap-1.5 px-gutter-sm py-1.5 rounded-sm font-body text-label-md transition-colors duration-state-change ${
                            isImported
                              ? "bg-success-container text-on-success-container"
                              : "bg-primary text-on-primary hover:bg-primary-container"
                          }`}
                        >
                          <span className="material-symbols-outlined text-[15px]">
                            {isImported ? "check_circle" : "input"}
                          </span>
                          <span>
                            {isImported ? "Imported to What-If" : "Import to What-If"}
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-wrap gap-gutter-xs pt-gutter-xs border-t border-outline-variant shrink-0">
        {quickChips.map((chip) => (
          <button
            key={chip}
            type="button"
            disabled={streaming}
            onClick={() => sendQuestion(chip)}
            className="px-gutter-sm py-1 rounded-full bg-surface-container-low border border-outline-variant hover:bg-surface-container text-on-surface font-body text-body-sm transition-colors duration-state-change disabled:opacity-50"
          >
            {chip}
          </button>
        ))}
      </div>

      {/* Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendQuestion(input);
        }}
        className="flex items-center gap-gutter-xs pt-gutter-xs border-t border-outline-variant shrink-0"
      >
        <label htmlFor="copilot-input" className="sr-only">
          Ask AI Copilot
        </label>
        <input
          id="copilot-input"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask to lower CPU/RAM, fit budget, or explain..."
          className="flex-1 rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-sm font-body text-body-md text-on-surface placeholder:text-outline focus:border-primary focus:outline-none"
        />
        <button
          type="submit"
          disabled={streaming || !input.trim()}
          aria-label="Send question"
          className="inline-flex items-center justify-center p-gutter-sm rounded-sm bg-primary text-on-primary hover:bg-primary-container transition-colors duration-state-change disabled:opacity-50"
        >
          <span className="material-symbols-outlined text-title-md" aria-hidden="true">
            send
          </span>
        </button>
      </form>
    </aside>
  );
}
