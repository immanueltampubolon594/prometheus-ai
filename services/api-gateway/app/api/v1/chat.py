import os
import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from app.core.guardrails import EnterpriseGuardrails

router = APIRouter()
H200_URL = os.getenv("H200_ENDPOINT", "http://172.22.44.41:8001")

# Kalimat penolakan baku untuk pertanyaan di luar cakupan
OUT_OF_SCOPE_REPLY = (
    "Prometheus adalah asisten enterprise untuk teknologi, AI, rekayasa perangkat lunak, data, "
    "keamanan siber, serta analisis dokumen dan kepatuhan perusahaan. "
    "Pertanyaan ini di luar cakupan saya."
)

# Aturan cakupan yang ditempel ke SEMUA mode
SCOPE_POLICY = f"""
SCOPE RULES (mandatory):
- You only help with: software engineering and coding, AI/ML and MLOps, data and analytics,
  cloud/DevOps/infrastructure, cybersecurity, and enterprise business topics such as finance,
  audit, legal compliance, and company documents.
- If the user's request is outside these topics (for example cooking, recipes, entertainment,
  celebrities, sports, romance, horoscopes, or personal health advice), do NOT answer it.
  Reply with exactly this sentence and nothing else:
  "{OUT_OF_SCOPE_REPLY}"
- If you are not sure about a fact, say so instead of guessing.

FORMAT RULES:
- Reply in the same language as the user.
- Use Markdown. Put every code sample in a fenced code block with its language, e.g. ```python.
"""

class ChatRequest(BaseModel):
    prompt: str
    agent_mode: str = "auto"
    temperature: float = 0.3

@router.post("/completions")
async def chat_completion(req: ChatRequest):
    # 1. Validasi Keamanan via Guardrails
    is_safe, message = EnterpriseGuardrails.validate_input(req.prompt)
    if not is_safe:
        raise HTTPException(status_code=403, detail=message)

    # 2. Tentukan System Prompt berdasarkan Agent Mode
    system_prompts = {
        "coder": "You are the PROMETHEUS Senior Software Architect. Write clean, production-ready, bug-free Python/TypeScript code with rigorous edge-case handling.",
        "analyst": "You are the PROMETHEUS Quantitative & Logic Analyst. Break down problems mathematically step-by-step before concluding.",
        "auditor": "You are the PROMETHEUS Enterprise Risk & Compliance Auditor. Identify anomalies, security flaws, and legal liabilities accurately.",
        "auto": "You are PROMETHEUS, an enterprise AI assistant running on NVIDIA H200. Deliver deep, structured, and executive-grade solutions."
    }
    role_prompt = system_prompts.get(req.agent_mode, system_prompts["auto"])
    selected_sys = f"{role_prompt}\n{SCOPE_POLICY}"

    # 3. Tembak Engine Model H200
    async with httpx.AsyncClient(timeout=120.0) as client:
        try:
            resp = await client.post(
                f"{H200_URL}/v1/generate",
                json={
                    "prompt": req.prompt,
                    "system_prompt": selected_sys,
                    "temperature": req.temperature,
                    "max_tokens": 1024
                }
            )
            resp.raise_for_status()
            data = resp.json()
            clean_response = EnterpriseGuardrails.sanitize_output(data["response"])
            return {
                "agent_used": req.agent_mode.upper(),
                "response": clean_response,
                "metrics": data.get("metrics", {})
            }
        except httpx.RequestError:
            raise HTTPException(status_code=503, detail="H200 Inference Cluster sedang offline atau belum dinyalakan.")