# AIOS — Adaptive Intelligent Cloud Resource Optimization, Validation & Autonomous Orchestration Platform

An AI-powered platform that analyzes application workloads, recommends infrastructure improvements (Economy, Balanced, Performance plans), explains decisions via a project-aware RAG Copilot, and validates configurations inside a Kubernetes sandbox.

## Project Structure

- `backend/` — FastAPI backend, AI Cloud Advisor, and RAG Copilot service
- `frontend/` — Next.js + Tailwind CSS dashboard (Step 2)
- `IMPLEMENTATION_PLAN.md` — Editable Step-by-Step implementation roadmap
- `final year project .pdf` — Original project vision and architecture specification

## Quick Start (Backend)

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

API docs will be available at `http://localhost:8000/docs`.
