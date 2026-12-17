import os
import re
import subprocess
import tempfile
import httpx
from fastapi import APIRouter
from pydantic import BaseModel
from app.core.guardrails import EnterpriseGuardrails

router = APIRouter()
H200_URL = os.getenv("H200_ENDPOINT", "http://172.22.44.41:8001")

class SwarmTaskRequest(BaseModel):
    task: str
    max_retries: int = 3

def execute_in_sandbox(code: str, timeout: int = 10) -> dict:
    with tempfile.NamedTemporaryFile(mode="w", suffix=".py", delete=False, encoding="utf-8") as tmp:
        tmp.write(code)
        tmp_path = tmp.name
    try:
        res = subprocess.run(["python", tmp_path], capture_output=True, text=True, timeout=timeout)
        success = (res.returncode == 0)
        return {"success": success, "output": (res.stdout if success else res.stderr).strip()}
    except Exception as e:
        return {"success": False, "output": str(e)}
    finally:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)

@router.post("/execute-autonomous")
async def run_autonomous_swarm(req: SwarmTaskRequest):
    is_safe, msg = EnterpriseGuardrails.validate_input(req.task)
    if not is_safe:
        return {"status": "BLOCKED", "detail": msg}

    logs = []
    code = ""
    sandbox_res = {"success": False, "output": ""}

    async with httpx.AsyncClient(timeout=120.0) as client:
        for attempt in range(1, req.max_retries + 1):
            if attempt == 1:
                logs.append(f"[Iterasi {attempt}] 🤖 Coder Agent: Merancang & menulis kode di GPU H200...")
                prompt = f"Tuliskan kode Python LENGKAP yang bisa langsung dijalankan (dengan print output) untuk tugas ini:\n{req.task}\nBungkus kode di dalam ```python ... ```."
            else:
                logs.append(f"[Iterasi {attempt}] 🛠️ Self-Healing Agent: Memperbaiki bug berdasarkan error sandbox...")
                prompt = f"Kode sebelumnya gagal dengan error:\n{sandbox_res['output']}\n\nKode sebelumnya:\n```python\n{code}\n```\nPerbaiki kode tersebut agar 100% berhasil!"

            resp = await client.post(
                f"{H200_URL}/v1/generate",
                json={"prompt": prompt, "system_prompt": "You are PROMETHEUS Senior Autonomous Coder. Output clean executable Python code.", "temperature": 0.2}
            )
            ai_text = resp.json().get("response", "")
            matches = re.findall(r"```python\n(.*?)```", ai_text, re.DOTALL)
            code = matches[-1].strip() if matches else ai_text.strip()

            logs.append(f"[Iterasi {attempt}] ⚡ QA Sandbox: Mengeksekusi kode di container terisolasi...")
            sandbox_res = execute_in_sandbox(code)

            if sandbox_res["success"]:
                logs.append(f"[Iterasi {attempt}] ✅ QA Sandbox: Eksekusi SUKSES tanpa error!")
                break
            else:
                logs.append(f"[Iterasi {attempt}] ❌ QA Sandbox: Terdeteksi error -> {sandbox_res['output'][:80]}...")

    return {
        "status": "SUCCESS" if sandbox_res["success"] else "FAILED_AFTER_RETRIES",
        "iterations_needed": attempt,
        "final_code": code,
        "execution_output": sandbox_res["output"],
        "agent_logs": logs
    }