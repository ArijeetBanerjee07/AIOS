import type { OptimizationPlan } from "@/lib/types";

export interface SimulatedPlanPoint {
  multiplier: number;
  label: string;
  demandRps: number;
  podsActive: number;
  monthlyCostUsd: number;
  estP95Ms: number;
  overBudget: boolean;
  exceedsCapacity: boolean;
  exceedsSla: boolean;
}

export interface PlanBreakpoints {
  budgetBreakText: string;
  capacityBreakText: string;
}

export function normalizeImportedCard(card: {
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
}, budgetCap: number): OptimizationPlan {
  const repMatch = String(card.replicas || "1-2").match(/(\d+)\s*[-–]\s*(\d+)/);
  const minRep = repMatch ? Math.max(1, Number(repMatch[1])) : 1;
  const maxRep = repMatch ? Math.max(minRep, Number(repMatch[2])) : Math.max(minRep + 1, 2);
  const cost = Number(card.monthly_cost_usd ?? 30);
  const maxRps = Number(card.max_rps ?? 140);

  return {
    tier: (card.tier || "Custom AI Plan") as OptimizationPlan["tier"],
    cpu_millicores: Math.round(Number(card.vcpu ?? 0.5) * 1000),
    memory_mb: Math.round(Number(card.ram_gb ?? 0.75) * 1024),
    min_replicas: minRep,
    max_replicas: maxRep,
    estimated_monthly_cost_usd: cost,
    savings_pct: 0,
    estimated_p95_latency_ms: Number(card.est_p95_ms ?? 160),
    max_supported_rps: maxRps,
    within_budget: cost <= budgetCap * 1.05,
    viable: true,
    status_label: card.status || "Imported AI Plan",
    rejection_reason: card.reason || null,
    sla_risk: "Low",
    cloud_sku: card.cloud_sku || "Custom AI Sizing",
    score: 85,
    rationale: card.reason || "Custom plan imported from AI Copilot.",
  };
}

export function simulateSelectedPlanAtMultiplier(
  plan: OptimizationPlan,
  baseRps: number,
  multiplier: number,
  budgetCap: number,
  slaTargetMs: number
): SimulatedPlanPoint {
  const demandRps = Number((baseRps * multiplier).toFixed(1));
  const minRep = Math.max(1, plan.min_replicas);
  const maxRep = Math.max(minRep, plan.max_replicas);
  const perPodCost = plan.estimated_monthly_cost_usd / minRep;
  const perPodRps = plan.max_supported_rps / maxRep;

  const rawNeededPods = Math.max(minRep, Math.ceil(demandRps / Math.max(perPodRps, 1)));
  const podsActive = Math.min(maxRep, rawNeededPods);
  const monthlyCostUsd = Math.round(perPodCost * podsActive);

  // Anchor latency at 1.0x close to plan's baseline p95, scaling nonlinearly past capacity
  const baseLoadRatio = Math.max(0.1, baseRps / Math.max(plan.max_supported_rps, 1));
  const simLoadRatio = Math.max(0.1, demandRps / Math.max(plan.max_supported_rps, 1));
  const scaleFactor =
    multiplier === 1.0
      ? 1.0
      : Math.max(1.0, (0.55 + 0.45 * Math.pow(simLoadRatio, 1.45)) / (0.55 + 0.45 * Math.pow(baseLoadRatio, 1.45)));

  const estP95Ms = Number((plan.estimated_p95_latency_ms * scaleFactor).toFixed(1));
  const exceedsCapacity = demandRps > plan.max_supported_rps;
  const exceedsSla = estP95Ms > slaTargetMs || exceedsCapacity;
  const overBudget = monthlyCostUsd > budgetCap;

  return {
    multiplier,
    label: `${multiplier.toFixed(1)}x`,
    demandRps,
    podsActive,
    monthlyCostUsd,
    estP95Ms,
    overBudget,
    exceedsCapacity,
    exceedsSla,
  };
}

export function computeSelectedPlanBreakpoints(
  plan: OptimizationPlan,
  baseRps: number,
  budgetCap: number
): PlanBreakpoints {
  const minRep = Math.max(1, plan.min_replicas);
  const maxRep = Math.max(minRep, plan.max_replicas);
  const perPodCost = plan.estimated_monthly_cost_usd / minRep;
  const perPodRps = plan.max_supported_rps / maxRep;

  let budgetBreakText = "";
  if (plan.estimated_monthly_cost_usd > budgetCap) {
    budgetBreakText = `Already exceeds $${budgetCap}/mo budget at 1.0x ($${plan.estimated_monthly_cost_usd.toFixed(0)}/mo base cost).`;
  } else {
    const maxBudgetPods = Math.floor(budgetCap / Math.max(perPodCost, 0.5));
    if (maxBudgetPods >= maxRep) {
      budgetBreakText = `Stays within $${budgetCap}/mo budget up to full ${maxRep}-pod limit ($${Math.round(perPodCost * maxRep)}/mo max).`;
    } else {
      const breakRps = Math.max(1, Math.round(maxBudgetPods * perPodRps));
      const breakMult = (breakRps / Math.max(baseRps, 1)).toFixed(2);
      const nextCost = Math.round((maxBudgetPods + 1) * perPodCost);
      budgetBreakText = `Breaks $${budgetCap}/mo budget above ~${breakMult}x (${breakRps} RPS), where autoscaling to ${maxBudgetPods + 1} pods costs $${nextCost}/mo.`;
    }
  }

  const maxCap = Math.round(plan.max_supported_rps);
  const slaMult = (maxCap / Math.max(baseRps, 1)).toFixed(2);
  let capacityBreakText = "";
  if (baseRps > maxCap) {
    capacityBreakText = `Already exceeds ${maxCap} RPS max capacity at 1.0x (${baseRps} RPS).`;
  } else {
    capacityBreakText = `Breaks max capacity (${maxCap} RPS) & SLA above ~${slaMult}x traffic — requires upgrading tier or raising max pods.`;
  }

  return { budgetBreakText, capacityBreakText };
}
