# AIOS Implementation Plan (Editable Roadmap)

> **4-Day RAG & Core Platform Feasibility:**
> Building the **RAG Copilot + Core FastAPI Backend** in 4 days is **100% feasible**, provided we follow a staged MVP approach:
> - **Days 1–2:** Backend API, Project Intake, AI Cloud Advisor (Economy/Balanced/Performance plans), and RAG Copilot (document ingestion + retrieval + LLM explanation).
> - **Days 3–4:** Next.js Frontend Dashboard (Project Wizard, Plan Comparison, RAG Copilot Chat) + initial Docker/Kubernetes YAML export.
> - **Post-MVP (Week 2+):** Live Kubernetes Sandbox (Minikube/Kind), Locust/k6 load generator, ML forecasting (XGBoost/LSTM), and RL Autopilot.

---

## STEP 1: Foundation & Backend API + RAG Copilot (Current Phase)
Goal: Get the FastAPI server running with project intake, rule/metric-based multi-plan advisor, and a working RAG Copilot.

- [x] Initialize Git repository and connect to `https://github.com/ArijeetBanerjee07/AIOS.git`
- [x] Create project structure (`backend/`, `frontend/`, `.gitignore`, `README.md`)
- [x] Set up FastAPI server (`backend/app/main.py`) with CORS and OpenAPI docs (`/docs`)
- [x] Build Project Intake endpoints (`POST /api/v1/projects`, `GET /api/v1/projects`)
- [x] Build AI Cloud Advisor endpoint (`POST /api/v1/advisor/analyze`, `POST /api/v1/advisor/what-if`)
  - Generates **Economy**, **Balanced**, and **Performance** Kubernetes resource plans
  - Estimates monthly cost, SLA risk, and over-provisioning savings
- [x] Build RAG Copilot endpoints (`POST /api/v1/rag/ingest`, `POST /api/v1/rag/query`, `GET /api/v1/rag/documents`, `GET /api/v1/rag/stats`, `POST /api/v1/rag/sync-pinecone`)
  - Indexes project context, K8s policies, and experiment docs into **Pinecone** with dense LLM embeddings (Gemini/OpenAI)
  - Exposes live vector DB stats (`/api/v1/rag/stats`) so indexed vectors and retrieved sources are transparent
- [ ] Add your `PINECONE_API_KEY` and `GEMINI_API_KEY` (or `OPENAI_API_KEY`) to `backend/.env` and call `POST /api/v1/rag/sync-pinecone`
- [ ] Add Kubernetes YAML generator (`deployment.yaml`, `service.yaml`, `hpa.yaml`) to Advisor output
- [ ] Add PostgreSQL persistence (SQLAlchemy/SQLModel) to replace in-memory storage

---

## STEP 2: Frontend Dashboard (Next.js + Tailwind CSS)
Goal: Build an interactive UI to submit workloads, compare optimization plans, and chat with the RAG Copilot.

- [ ] Initialize Next.js + Tailwind CSS app inside `frontend/`
- [ ] **Project Workspace Page:** Form to input service name, current CPU/RAM, replicas, latency target, and monthly budget (or upload CSV/YAML)
- [ ] **Advisor & Plans View:** Side-by-side cards for **Economy**, **Balanced**, and **Performance** plans with cost vs. SLA risk indicators
- [ ] **What-If Simulator:** Sliders for traffic multiplier (`2x`, `5x`), stricter latency limits, or budget caps
- [ ] **RAG Copilot Drawer:** Chat panel grounded in project docs, policies, and advisor findings
- [ ] **YAML Export:** One-click copy/download of generated `deployment.yaml` and `hpa.yaml`

---

## STEP 3: Kubernetes Sandbox, ML Forecasting & AI Autopilot
Goal: Upgrade from advisory recommendations to live validation, ML forecasting, and automated rollback.

- [ ] **ML Workload Forecaster:** Add time-series forecasting (scikit-learn / XGBoost / LSTM) for CSV/JSON workload history
- [ ] **Kubernetes Sandbox Runner:** Integrate `kubernetes` Python client with Kind/Minikube to deploy candidate manifests in isolated namespaces
- [ ] **Automated Load Testing:** Trigger Locust or k6 load profiles (stable, gradual, burst, spike)
- [ ] **Result Validator & Rollback Manager:** Compare baseline vs. candidate latency/errors/CPU and auto-rollback on SLA violation
- [ ] **AI Orchestrator State Machine:** Connect Intake -> Planner -> Safety Gate -> Executor -> Validator -> Learning Engine
