"use client";

import { useState, useRef, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { InfoTooltip } from "@/components/InfoTooltip";
import { apiUrl } from "@/lib/api";
import type { AdvisorAnalyzeResponse, ProjectRecord } from "@/lib/types";

interface CopilotMessage {
  id: string;
  role: "user" | "assistant";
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
  const [expanded, setExpanded] = useState(false);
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
      parts.push(`Current What-If Traffic Multiplier: ${multiplier}x (${analysis.metrics_source})`);
      parts.push(
        `Baseline Spend: $${analysis.baseline_monthly_cost_usd}/mo | Predicted Peak: ${analysis.predicted_peak_rps} RPS`
      );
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
    "Summarize this project",
    "Why Balanced plan?",
    "Impact at 2x traffic?",
  ];

  const containerClass = expanded
    ? "fixed inset-4 z-50 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-lg flex flex-col gap-gutter-md shadow-2xl"
    : "lg:col-span-4 bg-surface-container-lowest border border-outline-variant rounded-md p-gutter-md flex flex-col gap-gutter-sm lg:sticky lg:top-[70px] lg:h-[calc(100vh-92px)]";

  return (
    <aside className={containerClass}>
      <header className="flex items-center justify-between pb-gutter-sm border-b border-outline-variant shrink-0">
        <div className="flex items-center gap-gutter-xs">
          <span className="material-symbols-outlined text-title-lg text-primary" aria-hidden="true">
            smart_toy
          </span>
          <h2 className="font-headline text-title-lg text-on-surface">AI Copilot</h2>
          <InfoTooltip
            title="AI Copilot (Read-Only)"
            description="Reads your selected project's codebase, active What-If simulation, and cloud pricing rules to answer architecture and cost questions."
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

      {/* Active Project Context Pill */}
      {project && (
        <div className="flex items-center justify-between px-gutter-sm py-1.5 rounded bg-surface-container-low border border-outline-variant shrink-0">
          <span className="font-body text-body-sm text-on-surface-variant truncate">
            Context: <strong className="text-on-surface">{project.name}</strong>
          </span>
          <span className="font-mono text-[11px] text-secondary shrink-0">
            {multiplier.toFixed(1)}x sim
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
              Ask anything about {project ? project.name : "your project"}
            </span>
            <p className="font-body text-body-sm text-on-surface-variant leading-relaxed">
              I have loaded your codebase summary, cloud SKU pricing, and live Economy / Balanced /
              Performance numbers. Try a quick prompt below or type your own question.
            </p>
          </div>
        )}

        {messages.map((m) => (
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
              <div className="font-body text-body-md text-on-surface leading-relaxed space-y-2 [&>p]:m-0 [&>ul]:list-disc [&>ul]:pl-4 [&>ul]:space-y-1 [&>ol]:list-decimal [&>ol]:pl-4 [&>ol]:space-y-1 [&_strong]:font-semibold [&_strong]:text-on-surface [&_code]:font-mono [&_code]:text-[12px] [&_code]:bg-surface-container [&_code]:px-1 [&_code]:rounded-sm [&>h3]:font-headline [&>h3]:text-title-md [&>h3]:pt-1">
                {m.content ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                ) : (
                  <span className="text-on-surface-variant italic">
                    {streaming ? "Thinking..." : ""}
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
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
          placeholder="Ask about code, cost, SLA, or sizing..."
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
