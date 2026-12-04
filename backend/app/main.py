"""FastAPI application entrypoint for AIOS."""

from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import advisor, architecture, export, finops, health, projects, rag, sandbox
from app.config import get_settings
from app.db.init_db import init_db

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Initialize database tables in Neon PostgreSQL upon server startup
    try:
        init_db()
    except Exception as e:
        print(f"Warning: Database initialization encountered error: {e}")
    yield


app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    description="Adaptive Intelligent Cloud Resource Optimization, Validation & Autonomous Orchestration Platform",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# API Routers
app.include_router(health.router, prefix=settings.api_v1_prefix)
app.include_router(projects.router, prefix=settings.api_v1_prefix)
app.include_router(advisor.router, prefix=settings.api_v1_prefix)
app.include_router(rag.router, prefix=settings.api_v1_prefix)
app.include_router(sandbox.router, prefix=settings.api_v1_prefix)
app.include_router(finops.router, prefix=settings.api_v1_prefix)
app.include_router(export.router, prefix=settings.api_v1_prefix)
app.include_router(architecture.router, prefix=settings.api_v1_prefix)

# Serve the live Module 1 frontend
STATIC_DIR = Path(__file__).resolve().parent / "static"


@app.get("/", tags=["UI"])
@app.get("/app", tags=["UI"])
def serve_ui():
    index_file = STATIC_DIR / "index.html"
    return FileResponse(index_file)
