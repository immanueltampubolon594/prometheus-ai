from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from prometheus_fastapi_instrumentator import Instrumentator
from app.api.v1 import chat, swarm, rag, telemetry, sandbox, agent, bnd_mock, verify, kirimcepat_mock

app = FastAPI(
    title="PROMETHEUS-OS Enterprise API Gateway",
    description="Central Gateway with AI Guardrails, Autonomous Swarm Sandbox, Enterprise RAG & H200 Cluster Routing",
    version="2.0.0"
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

Instrumentator().instrument(app).expose(app)
app.include_router(chat.router, prefix="/api/v1/chat", tags=["1. Chat & Guardrails"])
app.include_router(swarm.router, prefix="/api/v1/swarm", tags=["2. Autonomous Self-Healing Swarm"])
app.include_router(rag.router, prefix="/api/v1/rag", tags=["3. Enterprise RAG & Audit"])
app.include_router(telemetry.router, prefix="/api/v1/telemetry", tags=["4. H200 MLOps Telemetry"])
app.include_router(sandbox.router, prefix="/api/v1/sandbox", tags=["5. Code Sandbox"])
app.include_router(agent.router, prefix="/api/v1/agent", tags=["6. Autonomous Integration Agent"])
app.include_router(verify.router, prefix="/api/v1/verify", tags=["7. Verified Code"])
app.include_router(bnd_mock.router, prefix="/mock/bnd", tags=["Mock BND Bank API"])
app.include_router(kirimcepat_mock.router, prefix="/mock/kirimcepat", tags=["Mock KirimCepat API"])


@app.get("/health", tags=["System"])
def system_health():
    return {"service": "prometheus-api-gateway", "status": "healthy"}