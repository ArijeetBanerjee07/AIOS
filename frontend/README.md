# AIOS Frontend (Next.js + Tailwind CSS)

Built using the **StrataKube AI Design System** (`Work Sans`, `DM Sans`, `DM Mono`, light-mode engineering console).

## Routes
- `/` — Home & platform overview
- `/dashboard` — 3-column AI Cloud Advisor Workspace (Project Services rail, Stack-Aware 3-Plan Matrix, Interactive What-If Simulator, Optional CSV/JSON Metric Upload, Live SVG Forecast Chart, and Streaming AI Copilot)
- `/import` — Project & workload history intake wizard

## Run Locally
```powershell
cd frontend
npm install
npm run dev
```

Make sure the FastAPI backend is running on `http://127.0.0.1:8000` (all `/api/v1/*` calls are proxied automatically via `next.config.mjs`).
