import json
import os
import sys
import time
import shutil
import tempfile
import subprocess

from fastapi import APIRouter
from pydantic import BaseModel, Field

router = APIRouter()

MAX_OUTPUT_CHARS = 20_000  # potong output yang terlalu panjang supaya browser tidak berat


class RunRequest(BaseModel):
    code: str
    filename: str = "main.py"
    stdin: str = ""  # input untuk program yang memakai input(); kosong = langsung EOF
    timeout_sec: int = Field(10, ge=1, le=30)


def strip_markdown_fence(code: str) -> str:
    # Jaga-jaga: buang pembungkus ```python ... ``` kalau ikut tertempel
    lines = code.strip().splitlines()
    if lines and lines[0].strip().startswith("```"):
        lines = lines[1:]
    if lines and lines[-1].strip() == "```":
        lines = lines[:-1]
    return "\n".join(lines)


def truncate(text: str) -> str:
    if len(text) <= MAX_OUTPUT_CHARS:
        return text
    return text[:MAX_OUTPUT_CHARS] + f"\n... (output dipotong, total {len(text)} karakter)"


def run_files(files: dict[str, str], entry: str, stdin: str, timeout_sec: int,
              extra_env: dict[str, str] | None = None) -> dict:
    """Tulis file-file ke folder sementara, jalankan `entry` sebagai proses Python terpisah, lalu hapus foldernya."""
    workdir = tempfile.mkdtemp(prefix="prometheus_run_")
    try:
        for name, content in files.items():
            with open(os.path.join(workdir, name), "w", encoding="utf-8") as f:
                f.write(content)
        script_path = os.path.join(workdir, entry)

        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUNBUFFERED"] = "1"
        env.update(extra_env or {})

        started = time.perf_counter()
        try:
            proc = subprocess.run(
                [sys.executable, entry],
                cwd=workdir,                 # program berjalan di folder sementara, bukan folder proyek
                input=stdin,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_sec,
                env=env,
            )
            timed_out = False
            stdout, stderr, exit_code = proc.stdout, proc.stderr, proc.returncode
        except subprocess.TimeoutExpired as e:
            timed_out = True
            stdout = e.stdout if isinstance(e.stdout, str) else (e.stdout or b"").decode("utf-8", "replace")
            stderr = e.stderr if isinstance(e.stderr, str) else (e.stderr or b"").decode("utf-8", "replace")
            exit_code = None
        duration_ms = round((time.perf_counter() - started) * 1000)

        # Rapikan path folder sementara di pesan error supaya mudah dibaca
        stderr = (stderr or "").replace(script_path, entry).replace(workdir, ".")

        return {
            "filename": entry,
            "stdout": truncate(stdout or ""),
            "stderr": truncate(stderr),
            "exit_code": exit_code,
            "timed_out": timed_out,
            "timeout_sec": timeout_sec,
            "duration_ms": duration_ms,
            "python_version": sys.version.split()[0],
        }
    finally:
        shutil.rmtree(workdir, ignore_errors=True)  # folder sementara selalu dihapus


@router.post("/run")
def run_code(req: RunRequest):
    # Fungsi biasa (bukan async): FastAPI menjalankannya di thread terpisah,
    # jadi proses yang lama tidak membuat server macet.
    safe_name = os.path.basename(req.filename) or "main.py"
    if not safe_name.endswith(".py"):
        safe_name += ".py"
    code = strip_markdown_fence(req.code)

    # File hasil Agent Run (misalnya bnd_client.py, kirimcepat_client.py): jalankan contoh pemakaiannya
    # dengan pengaturan server tiruan skenario itu. Kredensial disiapkan di server, bukan dari browser.
    from app.api.v1 import agent
    sc = next((s for s in agent.SCENARIOS.values() if s["client_file"] == safe_name and s.get("demo")), None)
    if sc:
        res = run_files({safe_name: code, "demo_run.py": sc["demo"]}, "demo_run.py", "", 30, sc["env"]())
        res["filename"] = safe_name
        res["scenario_title"] = sc["title"]
        res["stderr"] = res["stderr"].replace("demo_run.py", "contoh pemakaian")
        # Pisahkan ringkasan terstruktur (baris __DEMO__) dari output biasa
        marker = res["stdout"].rfind("__DEMO__")
        if marker != -1:
            line_end = res["stdout"].find("\n", marker)
            raw = res["stdout"][marker + len("__DEMO__"): line_end if line_end != -1 else None]
            try:
                res["demo"] = json.loads(raw)
            except ValueError:
                pass
            res["stdout"] = res["stdout"][:marker].rstrip() + "\n"
        return res

    return run_files({safe_name: code}, safe_name, req.stdin, req.timeout_sec)