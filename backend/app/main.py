"""FastAPI application entrypoint for AIOS."""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api import advisor, health, projects, rag
from app.config import get_settings

settings = get_settings()

app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    description="Adaptive Intelligent Cloud Resource Optimization, Validation & Autonomous Orchestration Platform",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router, prefix=settings.api_v1_prefix)
app.include_router(projects.router, prefix=settings.api_v1_prefix)
app.include_router(advisor.router, prefix=settings.api_v1_prefix)
app.include_router(rag.router, prefix=settings.api_v1_prefix)


@app.get("/", tags=["Root"])
def root() -> dict[str, str]:
    return {
        "message": "AIOS Backend is running",
        "docs": "/docs",
        "health": f"{settings.api_v1_prefix}/health",
    }
