export interface WorkloadProfile {
  cpu_millicores: number;
  memory_mb: number;
  replicas: number;
  avg_cpu_utilization: number;
  avg_memory_utilization: number;
  requests_per_second: number;
  p95_latency_ms: number;
}

export interface SLATarget {
  max_p95_latency_ms: number;
  target_availability: number;
  monthly_budget_usd: number;
}

export interface ProjectDocumentOut {
  id: string;
  filename: string;
  file_type: string;
  file_size_bytes: number;
  uploaded_at: string;
}

export interface ContextData {
  project_id?: string;
  detected_languages?: string[];
  detected_frameworks?: string[];
  detected_dependencies?: string[];
  infrastructure_files?: string[];
  document_files?: string[];
  total_files?: number;
  file_tree?: string[];
  architecture_summary?: string;
  uploaded_metrics_series?: Array<{
    timestamp: string;
    cpu_pct: number;
    memory_pct: number;
    rps: number;
    latency_ms: number;
  }>;
}

export interface ProjectRecord {
  id: string;
  name: string;
  namespace: string;
  project_url?: string | null;
  docker_image?: string | null;
  source_type: string;
  archive_filename?: string | null;
  description?: string | null;
  workload: WorkloadProfile;
  sla: SLATarget;
  documents: ProjectDocumentOut[];
  context_data?: ContextData | null;
  created_at: string;
  updated_at?: string | null;
}

export interface ForecastPoint {
  time_label: string;
  multiplier: number;
  predicted_rps: number;
  lower_rps: number;
  upper_rps: number;
  economy_cap_rps: number;
  balanced_cap_rps: number;
  performance_cap_rps: number;
  cpu_pct: number;
}

export type CloudProvider = "aws" | "gcp" | "azure" | "digitalocean";

export interface OptimizationPlan {
  tier: string;
  cpu_millicores: number;
  memory_mb: number;
  min_replicas: number;
  max_replicas: number;
  estimated_monthly_cost_usd: number;
  savings_pct: number;
  estimated_p95_latency_ms: number;
  max_supported_rps: number;
  within_budget: boolean;
  viable: boolean;
  status_label: string;
  rejection_reason?: string | null;
  sla_risk: "Low" | "Medium" | "High";
  cloud_sku: string;
  score: number;
  rationale: string;
}

export interface SavedPlanRecord {
  id: string;
  project_id: string;
  cloud_provider: CloudProvider;
  source: "advisor" | "copilot_import";
  base_rps: number;
  budget_cap_usd: number;
  is_active: boolean;
  plan: OptimizationPlan;
  created_at?: string | null;
}

export interface AdvisorAnalyzeResponse {
  project_id?: string | null;
  cloud_provider?: CloudProvider;
  use_spot?: boolean;
  spot_supported?: boolean;
  include_control_plane?: boolean;
  control_plane_cost_usd?: number;
  control_plane_label?: string;
  pricing_source?: string;
  pricing_is_live?: boolean;
  pricing_fetched_at?: string | null;
  provider_note?: string | null;
  service_name: string;
  detected_stack: string[];
  base_rps: number;
  baseline_monthly_cost_usd: number;
  over_provisioned: boolean;
  over_provisioned_pct: number;
  predicted_peak_rps: number;
  forecast_confidence: number;
  sla_target_ms: number;
  monthly_budget_usd: number;
  metrics_source: string;
  findings: string[];
  forecast_series: ForecastPoint[];
  plans: OptimizationPlan[];
}
