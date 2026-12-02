"use client";

import { useState, useRef, useEffect } from "react";
import type { AdvisorAnalyzeResponse, ProjectRecord } from "@/lib/types";

interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
  title?: string;
  content: string;
}

interface CopilotPanelProps {
  project: ProjectRecord | null;
  analysis: AdvisorAnalyzeResponse | null;
  multiplier: number;
}

export function CopilotPanel({ project, analysis, multiplier }: CopilotPanelProps) {
  const [messages, setMessages] = useState<CopilotMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [messages]);

  const buildContext = () => {
    if (!project) return "No project currently selected.";
    const parts = [
      `Project: ${project.name} (id: ${project.id})`,
      `Description: ${project.description || "N/A"}`,
      `Source URL: ${project.project_url || "N/A"} | Docker: ${project.docker_image || "N/A"}`,
      `Monthly Budget Cap: $${project.sla?.monthly_budget_usd || 100}/mo | Max P95 SLA: ${project.sla?.max_p95_latency_ms || 250}ms`,
    ];
    if (project.context_data?.architecture_summary) {
      parts.push(`Codebase Summary:\n${project.context_data.architecture_summary}`);
    }
    if (analysis) {
      parts.push(`Current What-If Traffic Multiplier: ${multiplier}x`);
      parts.push(`Baseline Spend: $${analysis.baseline_monthly_cost_usd}/mo | Predicted Peak: ${analysis.predicted_peak_rps} RPS`);
      parts.push(
        "Generated Candidate Plans:\n" +
          analysis.plans
            .map(
              (p) =>
                `- ${p.tier}: $${p.estimated_monthly_cost_usd}/mo (${p.savings_pct}%), ${p.min_replicas}-${p.max_replicas} replicas, ${p.cpu_millicores}m CPU, ${p.memory_mb}MB RAM, est p95 ${p.estimated_p95_latency_ms}ms (${p.sla_risk} Risk), SKU: ${p.cloud_sku}`
            )
            .join("\n")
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
      title: "AI Advisor",
      content: "",
    };

    setMessages((prev) => [...prev, userMsg, assistantPlaceholder]);
    setInput("");
    setStreaming(true);

    try {
      const resp = await fetch("/api/v1/rag/stream", {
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
    "Why Balanced plan?",
    "Impact at 2x traffic?",
    "Explain cloud SKU cost",
  ];

  return (
    <aside className="lg:col-span-3 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-md lg:sticky lg:top-20">
      <header className="flex items-center justify-between pb-gutter-sm border-b border-outline-variant">
        <div className="flex items-center gap-gutter-xs">
          <span className="material-symbols-outlined text-title-lg text-primary" aria-hidden="true">
            smart_toy
          </span>
          <h2 className="font-headline text-title-lg text-on-surface">AI Copilot</h2>
        </div>
        <span className="font-body text-label-md text-secondary">Advisor Mode</span>
      </header>

      {/* Feed */}
      <div
        ref={feedRef}
        className="flex flex-col gap-gutter-sm max-h-[420px] overflow-y-auto pr-1"
      >
        {analysis && (
          <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs">
            <span className="font-body text-label-md text-secondary">Live Stack Insight</span>
            <p className="font-body text-body-sm text-on-surface text-pretty">
              {analysis.findings[0] || "Ready to evaluate Economy, Balanced, and Performance plans."}
            </p>
            <div className="flex flex-wrap gap-gutter-xs pt-gutter-xs">
              {analysis.detected_stack.slice(0, 3).map((tag) => (
                <span
                  key={tag}
                  className="font-mono text-[11px] px-1.5 py-0.5 rounded-sm bg-surface-container-lowest border border-outline-variant text-on-surface-variant"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        )}

        {messages.length === 0 && (
          <div className="bg-surface-container-low border border-outline-variant rounded p-gutter-sm flex flex-col gap-gutter-xs">
            <span className="font-body text-label-md text-on-surface">Read-Only Governance</span>
            <p className="font-body text-body-sm text-on-surface-variant text-pretty">
              Ask why a plan was scored highest, how What-If spikes affect replicas, or what cloud
              instances fit your stack.
            </p>
          </div>
        )}

        {messages.map((m) => (
          <div
            key={m.id}
            className={`rounded p-gutter-sm flex flex-col gap-gutter-xs border ${
              m.role === "user"
                ? "bg-primary/5 border-primary/25 ml-3"
                : "bg-surface-container-low border-outline-variant"
            }`}
          >
            <span
              className={`font-body text-label-sm ${
                m.role === "user" ? "text-primary font-semibold" : "text-secondary font-semibold"
              }`}
            >
              {m.role === "user" ? "You" : m.title || "AI Advisor"}
            </span>
            <p className="font-body text-body-sm text-on-surface whitespace-pre-wrap leading-relaxed">
              {m.content || (streaming ? "Thinking..." : "")}
            </p>
          </div>
        ))}
      </div>

      {/* Quick Prompts */}
      <div className="flex flex-col gap-gutter-xs pt-gutter-sm border-t border-outline-variant">
        <span className="font-body text-label-md text-on-surface-variant">Ask about this project</span>
        <div className="flex flex-wrap gap-gutter-xs">
          {quickChips.map((chip) => (
            <button
              key={chip}
              type="button"
              disabled={streaming}
              onClick={() => sendQuestion(chip)}
              className="px-gutter-sm py-gutter-xs rounded-full bg-surface-container-low border border-outline-variant hover:bg-surface-container text-on-surface font-body text-body-sm transition-colors duration-state-change disabled:opacity-50"
            >
              {chip}
            </button>
          ))}
        </div>
      </div>

      {/* Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          sendQuestion(input);
        }}
        className="flex items-center gap-gutter-xs pt-gutter-sm border-t border-outline-variant"
      >
        <label htmlFor="copilot-input" className="sr-only">
          Ask AI Copilot
        </label>
        <input
          id="copilot-input"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about SLA, cost, or stack..."
          className="flex-1 rounded-sm border border-outline-variant bg-surface-container-lowest px-gutter-sm py-gutter-xs font-body text-body-md text-on-surface placeholder:text-outline focus:border-primary focus:outline-none"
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
