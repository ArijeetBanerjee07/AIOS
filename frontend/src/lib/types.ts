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

export type DriverMode = "kubernetes" | "docker" | "simulator";
export type ContainerSource = "auto" | "project_image" | "auto_dockerfile" | "workload_twin";
export type TrafficProfile = "steady" | "ramp" | "burst";

export interface SandboxPreflight {
  docker_running: boolean;
  docker_version?: string | null;
  docker_message: string;
  k8s_ready: boolean;
  k8s_context?: string | null;
  k8s_message: string;
  metrics_server_ready: boolean;
  metrics_server_message: string;
  detected_dockerfile_path?: string | null;
  project_docker_image?: string | null;
  detected_stack: string[];
  recommended_container_source: ContainerSource;
  recommended_driver: DriverMode;
  setup_steps: string[];
}

export interface SandboxBundle {
  project_id: string;
  plan_tier: string;
  sandbox_namespace: string;
  container_image_name: string;
  dockerfile_source: "repository" | "synthesized";
  hardened?: boolean;
  keda_enabled?: boolean;
  cost_center?: string;
  environment?: string;
  namespace_yaml: string;
  deployment_yaml: string;
  hpa_yaml: string;
  service_yaml: string;
  pdb_yaml?: string;
  resource_quota_yaml?: string;
  keda_yaml?: string;
  dockerfile: string;
}

export interface SafetyCheckItem {
  rule: string;
  passed: boolean;
  detail: string;
}

export interface PodStateItem {
  name: string;
  status: "Pending" | "Running" | "Scaling" | "OOMKilled" | "Terminated" | "Error";
  cpu_pct: number;
  memory_mb: number;
  restarts: number;
  pod_ip?: string | null;
  node_name?: string | null;
  role: "candidate" | "baseline";
}

export interface ClusterProofData {
  namespace: string;
  target_service_dns: string;
  loadgen_pod?: string | null;
  total_requests_sent: number;
  http_200_count: number;
  http_error_count: number;
  kubectl_events: string[];
  note: string;
}

export interface TelemetryPoint {
  elapsed_sec: number;
  target_rps: number;
  achieved_rps: number;
  predicted_p95_ms: number;
  actual_p95_ms: number;
  error_rate_pct: number;
  pods_active: number;
  avg_cpu_pct: number;
}

export interface ABComparisonResult {
  baseline_tier: string;
  baseline_monthly_cost_usd: number;
  baseline_cpu_millicores: number;
  baseline_memory_mb: number;
  baseline_replicas: number;
  baseline_p95_ms: number;
  baseline_error_pct: number;
  candidate_tier: string;
  candidate_monthly_cost_usd: number;
  candidate_cpu_millicores: number;
  candidate_memory_mb: number;
  candidate_replicas_peak: number;
  candidate_p95_ms: number;
  candidate_error_pct: number;
  cost_savings_pct: number;
  winner: "candidate" | "baseline" | "tie";
  summary: string;
}

export interface SandboxRunRecord {
  id: string;
  project_id: string;
  saved_plan_id?: string | null;
  plan_tier: string;
  cloud_provider: string;
  driver_mode: DriverMode;
  container_source: string;
  traffic_profile: TrafficProfile;
  surge_multiplier: number;
  duration_seconds: number;
  compare_baseline: boolean;
  keep_alive?: boolean;
  status: "queued" | "running" | "completed" | "rolled_back" | "aborted" | "failed";
  current_stage?: string;
  progress_pct: number;
  pods_kept_alive?: boolean;
  active_namespace?: string | null;
  safety_gate_passed: boolean;
  verdict: "PENDING" | "KEEP" | "ROLLBACK" | "ABORTED";
  verdict_reason?: string | null;
  predicted_p95_ms: number;
  actual_p50_ms: number;
  actual_p95_ms: number;
  actual_p99_ms: number;
  achieved_rps: number;
  error_rate_pct: number;
  pods_peak: number;
  oom_kills: number;
  sla_target_ms: number;
  base_rps: number;
  safety_checks: SafetyCheckItem[];
  live_pods: PodStateItem[];
  timeline: TelemetryPoint[];
  ab_comparison?: ABComparisonResult | null;
  cluster_proof?: ClusterProofData | null;
  logs: string[];
  created_at: string;
  completed_at?: string | null;
}

export interface NodeVmOption {
  sku_name: string;
  vcpu: number;
  memory_gb: number;
  monthly_node_cost_usd: number;
  nodes_needed_min: number;
  nodes_needed_peak: number;
  total_monthly_cost_min_usd: number;
  total_monthly_cost_peak_usd: number;
  pods_per_node: number;
  cpu_pack_pct: number;
  ram_pack_pct: number;
  ha_warning?: string | null;
  recommended: boolean;
}

export interface RightsizingRecommendation {
  has_sandbox_telemetry: boolean;
  source_run_id?: string | null;
  source_run_driver?: string | null;
  measured_p95_ms?: number | null;
  measured_cpu_pct?: number | null;
  measured_ram_mb?: number | null;
  current_cpu_millicores: number;
  current_memory_mb: number;
  current_min_replicas: number;
  current_max_replicas: number;
  current_monthly_cost_usd: number;
  recommended_cpu_millicores: number;
  recommended_memory_mb: number;
  recommended_min_replicas: number;
  recommended_max_replicas: number;
  recommended_monthly_cost_usd: number;
  needs_change?: boolean;
  ram_slack_pct: number;
  cpu_slack_pct: number;
  monthly_savings_usd: number;
  annual_savings_usd: number;
  summary: string;
}

export interface FinopsAiReview {
  powered_by: string;
  is_llm_generated: boolean;
  verdict_badge: string;
  headline: string;
  what_to_expect: string;
  spec_explanation: string;
  problems_and_next_steps: string[];
  fix_summary: string;
  generated_at: string;
}

export interface GuardrailCheckItem {
  id: string;
  category: "Reliability" | "Security" | "FinOps";
  rule: string;
  passed: boolean;
  fixable?: boolean;
  detail: string;
}

export interface PreviousPlanSnapshot {
  tier: string;
  cpu_millicores: number;
  memory_mb: number;
  min_replicas: number;
  max_replicas: number;
  monthly_cost_usd: number;
  source_label: string;
}

export interface UnitEconomicsSummary {
  monthly_requests_millions: number;
  baseline_cost_per_million_usd: number;
  plan_cost_per_million_usd: number;
  vm_node_cost_per_million_usd: number;
  annual_savings_vs_baseline_usd: number;
  waste_reduction_pct: number;
}

export interface KedaComparison {
  enabled: boolean;
  always_on_monthly_usd: number;
  keda_offpeak_monthly_usd: number;
  estimated_offpeak_savings_pct: number;
  keda_scaledobject_yaml: string;
}

export interface FinopsReportResponse {
  project_id: string;
  project_name: string;
  cloud_provider: string;
  pricing_source: string;
  plan_tier: string;
  base_rps: number;
  sla_target_ms: number;
  hardened: boolean;
  fixed_rules?: string[];
  cost_center: string;
  environment: string;
  previous_plan?: PreviousPlanSnapshot | null;
  node_options: NodeVmOption[];
  karpenter_nodepool_yaml: string;
  rightsizing: RightsizingRecommendation;
  readiness_score: number;
  guardrails: GuardrailCheckItem[];
  deployment_yaml?: string;
  pdb_yaml: string;
  resource_quota_yaml: string;
  unit_economics: UnitEconomicsSummary;
  keda: KedaComparison;
  ai_review?: FinopsAiReview | null;
}

export interface ValidationCheckItem {
  id: string;
  section: "gate" | "kubernetes" | "dockerfile";
  title: string;
  status: "pass" | "warning" | "fail";
  summary: string;
  detail: string;
  ai_fix_prompt?: string | null;
}

export interface ManifestDryRunResult {
  filename: string;
  kind: string;
  resource_name: string;
  status: "valid" | "warning" | "error";
  message: string;
}

export interface K8sDryRunReport {
  mode: "server-dry-run" | "client-dry-run" | "yaml-schema";
  cluster_reachable: boolean;
  passed: boolean;
  command: string;
  raw_output: string;
  manifests: ManifestDryRunResult[];
}

export interface ExportFileItem {
  path: string;
  category: "k8s" | "helm" | "ci" | "docker" | "docs";
  label: string;
  content: string;
}

export interface HandoffChecklistItem {
  id: string;
  title: string;
  description: string;
  example: string;
}

export interface GreenOpsRegionOption {
  region_code: string;
  region_label: string;
  carbon_gco2_per_kwh: number;
  energy_source: string;
}

export interface GreenOpsConfig {
  enabled: boolean;
  selected_region: string;
  baseline_region: string;
  selected_carbon_gco2_per_kwh: number;
  baseline_carbon_gco2_per_kwh: number;
  monthly_kwh_est: number;
  monthly_co2_kg_baseline: number;
  monthly_co2_kg_selected: number;
  co2_reduction_pct: number;
  annual_co2_saved_kg: number;
  available_regions: GreenOpsRegionOption[];
}

export interface ExportReportResponse {
  project_id: string;
  project_name: string;
  cloud_provider: string;
  plan_tier: string;
  validated_at: string;
  overall_status: "ready" | "warnings" | "blocked";
  readiness_score: number;
  pass_count: number;
  warning_count: number;
  fail_count: number;
  gate_checks: ValidationCheckItem[];
  dockerfile_checks: ValidationCheckItem[];
  k8s_dry_run: K8sDryRunReport;
  greenops: GreenOpsConfig;
  export_files: ExportFileItem[];
  handoff_checklist: HandoffChecklistItem[];
  release_report_md: string;
  audit_report_html: string;
  deploy_guide_md: string;
}

export interface ArchRouteItem {
  method: string;
  path: string;
  source_file: string;
}

export interface ArchNode {
  id: string;
  label: string;
  subtitle: string;
  category: "client" | "gateway" | "compute" | "autoscaler" | "data" | "ai" | "security";
  status: string;
  metrics_badge: string;
  details: string[];
  files: string[];
}

export interface ArchEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  protocol: string;
  animated: boolean;
}

export interface ArchitectureGraphResponse {
  project_id: string;
  project_name: string;
  cloud_provider: string;
  plan_tier: string;
  base_rps: number;
  sla_target_ms: number;
  cpu_millicores: number;
  memory_mb: number;
  min_replicas: number;
  max_replicas: number;
  monthly_cost_usd: number;
  hardened: boolean;
  greenops_region: string;
  scanned_files_count: number;
  detected_stack: string[];
  discovered_routes: ArchRouteItem[];
  env_vars: string[];
  nodes: ArchNode[];
  edges: ArchEdge[];
  mermaid_diagram: string;
  latest_run_id?: string | null;
  latest_run_verdict?: string | null;
  latest_run_p95_ms?: number | null;
}

export interface CopilotActionCard {
  action:
    | "launch_sandbox"
    | "apply_tuned_plan"
    | "fix_finops_rule"
    | "fix_finops_all"
    | "enable_greenops"
    | "open_architecture"
    | "open_export";
  label: string;
  surge?: number;
  profile?: "steady" | "ramp" | "burst";
  driver?: DriverMode | "auto";
  rule_id?: string;
}
