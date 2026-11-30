# Cloud Infrastructure Services, Pricing & Kubernetes Sizing Rules

## 1. Cloud Compute Instance Catalog & Monthly Pricing (US Regions)

### AWS (Amazon Web Services)
- **t4g.micro** (Graviton2 ARM, 2 vCPU, 1 GB RAM): ~$6.13 / month (Dev/Staging or lightweight microservice)
- **t4g.small** (Graviton2 ARM, 2 vCPU, 2 GB RAM): ~$12.26 / month (Standard single-service API)
- **t4g.medium** (Graviton2 ARM, 2 vCPU, 4 GB RAM): ~$24.53 / month (Production API with cache/background tasks)
- **t4g.large** (Graviton2 ARM, 2 vCPU, 8 GB RAM): ~$49.06 / month (High-concurrency web apps)
- **c6g.large** (Graviton2 ARM Compute-optimized, 2 vCPU, 4 GB RAM): ~$49.64 / month (CPU-intensive ML/RAG inference)
- **m6g.large** (Graviton2 ARM General-purpose, 2 vCPU, 8 GB RAM): ~$56.21 / month
- **EKS Cluster Management Fee**: $73.00 / month (or free on local Minikube / Kind / K3s)

### Google Cloud Platform (GCP)
- **e2-micro** (2 shared vCPU, 1 GB RAM): ~$7.11 / month
- **e2-small** (2 shared vCPU, 2 GB RAM): ~$14.22 / month
- **e2-medium** (2 shared vCPU, 4 GB RAM): ~$28.44 / month (Recommended production baseline)
- **e2-standard-2** (2 vCPU, 8 GB RAM): ~$48.92 / month
- **GKE Cluster Management Fee**: $73.00 / month (1 zonal cluster free tier per billing account)

### DigitalOcean & Lightweight Cloud Providers
- **Basic Droplet** (1 vCPU, 1 GB RAM, 25 GB SSD): $6.00 / month
- **Basic Droplet** (1 vCPU, 2 GB RAM, 50 GB SSD): $12.00 / month
- **General Purpose** (2 vCPU, 4 GB RAM, 80 GB SSD): $24.00 / month
- **Managed Kubernetes (DOKS)**: Free control plane; pay only for worker nodes ($12 - $24 / node).

---

## 2. Kubernetes Pod Sizing & Resource Allocation Formulas

### Standard Web API (FastAPI, Express.js, Flask, Go, Gin)
- **Resource Requests (Guaranteed Allocation)**:
  - CPU: `250m` (0.25 vCPU) to `500m` (0.5 vCPU) per pod.
  - Memory: `256Mi` to `512Mi` per pod.
- **Resource Limits (Burst Ceilings)**:
  - CPU: `1000m` (1.0 vCPU) to allow fast cold starts and burst traffic handling.
  - Memory: `768Mi` to `1024Mi` (1.5x requests to prevent unexpected OOMKilled evictions).
- **Replica Strategy**:
  - Minimum: `2` pods across availability zones for 99.9% uptime SLA.
  - Maximum: `6` to `10` pods during traffic peaks.

### Full-Stack & SSR Applications (Next.js, Remix, Nuxt)
- **Resource Requests**: `300m` CPU, `512Mi` RAM per pod.
- **Resource Limits**: `800m` CPU, `1024Mi` RAM per pod.
- **Replicas**: Min `2`, Max `8`.

### AI, RAG & Vector Search Microservices (LangChain, ChromaDB, Embeddings, PyTorch)
- **Resource Requests**: `500m` to `1000m` CPU, `1024Mi` to `2048Mi` RAM.
- **Resource Limits**: `2000m` CPU, `3072Mi` RAM.
- **Note**: Decouple intensive vector embeddings or LLM calls to hosted serverless APIs (e.g. Pinecone Serverless, Groq, OpenAI) to keep container footprints lightweight and eliminate costly GPU VM requirements.

---

## 3. Horizontal Pod Autoscaling (HPA) & Safety Guardrails

- **Target Utilization**: Trigger scaling when average CPU exceeds `70%` or memory exceeds `75%`.
- **Scaling Formulas**:
  $$\text{Target Replicas} = \left\lceil \text{Current Replicas} \times \left( \frac{\text{Current Utilization}}{\text{Target Utilization}} \right) \right\rceil$$
- **Safety Policy**:
  - Never allow replica scale-down to less than `2` in production (prevents downtime during rolling deployments).
  - Enforce PodDisruptionBudgets (`minAvailable: 1`).
  - Rate-limit scale-down (`scaleDown.stabilizationWindowSeconds: 300`) to avoid thrashing (flapping).

---

## 4. Multi-Plan Cost & Architecture Optimization Tiers

1. **Economy Tier**:
   - Focus: Maximum cloud cost savings for early-stage or dev/staging environments.
   - Sizing: Shared burstable instances (e.g. `t4g.small` or DigitalOcean $12 droplet).
   - Scaling: Min 1 replica, Max 3 replicas.
   - Expected monthly compute cost: **$15 - $30 / month**.
2. **Balanced Tier (Recommended Default)**:
   - Focus: Optimal cost-performance trade-off with zero-downtime SLA.
   - Sizing: Dedicated 2 vCPU / 4 GB instances (e.g. `t4g.medium` or GCP `e2-medium`).
   - Scaling: Min 2 replicas, Max 6 replicas with automated HPA.
   - Expected monthly compute cost: **$45 - $80 / month**.
3. **Performance Tier**:
   - Focus: Sub-50ms latency, high throughput, and resilience against sudden 5x traffic surges.
   - Sizing: Compute-optimized instances (e.g. AWS `c6g.large` or GCP `e2-standard-2`).
   - Scaling: Min 3 replicas, Max 12 replicas.
   - Expected monthly compute cost: **$90 - $180 / month**.
