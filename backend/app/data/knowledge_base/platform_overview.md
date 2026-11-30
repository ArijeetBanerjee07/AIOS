# AIOS Platform Overview & Optimization Policies

## Core Vision
AIOS (Adaptive Intelligent Cloud Resource Optimization, Validation and Autonomous Orchestration Platform) has two connected modes:
1. **AI Cloud Advisor**: Studies application requirements, workload history, budget, and SLA targets to generate three candidate optimization plans: Economy, Balanced, and Performance.
2. **AI Cloud Autopilot & Kubernetes Sandbox**: Tests selected plans in an isolated Kubernetes namespace using repeatable load tests (Locust or k6), measures real CPU, RAM, latency, and error metrics, keeps successful changes, and rolls back failed ones.

## Safety & Governance Rules
- The LLM and RAG Copilot NEVER execute direct infrastructure changes or bypass the Safety & Policy Gate.
- Every candidate configuration must pass guardrail checks (maximum replicas, CPU/RAM caps, protected namespaces) before running in the Kubernetes sandbox.
- If P95 latency, error rate, or cost proxy breaches the SLA target during an experiment, the Rollback Manager automatically restores the last safe configuration.

## Multi-Plan Strategy
- **Economy**: Minimizes monthly cloud spend while targeting acceptable latency within SLA limits; best for dev/staging or cost-sensitive workloads.
- **Balanced**: Optimizes the trade-off between cost savings, resource headroom, and P95 latency; recommended default for production services.
- **Performance**: Prioritizes lowest latency and burst resilience with higher replica headroom and CPU/memory allocation.
