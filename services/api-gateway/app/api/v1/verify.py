"""
Verified Code: jawaban berisi kode diuji dulu sebelum diberikan ke pengguna.

Alur (tidak ditampilkan ke pengguna, hanya hasil akhirnya):
  0. PENGUJI (model besar, Groq) menentukan nama fungsi + menulis TES dari permintaan pengguna saja,
     tanpa melihat kode. Tes yang ditulis model yang sama dengan pembuat kode hanya mengulang
     pemahaman model itu sendiri, jadi penguji harus pihak yang terpisah.
  1. PROGRAMMER (model kecil, Prometheus-7B di H200) menulis SOLUSI dengan nama fungsi itu, tanpa melihat tes.
  2. Tes dijalankan di sandbox (proses Python terpisah, folder sementara).
  3. Kalau ada tes gagal: model memperbaiki SOLUSI. Tes DIKUNCI, tidak boleh diubah.
  4. Kalau error yang sama terulang 2x: eskalasi ke model besar (Groq), sama seperti Agent Run.
  5. Hasil: kode terbaik + berapa tes yang lulus. Kalau tidak semua lulus, dilaporkan jujur.
"""
import ast
import json
import re
import time

import httpx
from fastapi import APIRouter
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.api.v1 import agent as agent_mod      # memakai ulang konfigurasi model & eskalasi dari Agent Run
from app.api.v1 import sandbox

router = APIRouter()

SYSTEM_PROMPT = ("You are PROMETHEUS, a careful senior software engineer. You write correct, tested Python code "
                 "and follow the requested output format exactly.")
NOT_TESTABLE = "TIDAK_BISA_DIUJI"
MAX_TESTS = 15
DEADLINE_SEC = 90          # batas waktu total; lewat dari ini, kembalikan hasil terbaik yang ada
SMALL_MAX_TOKENS = 900    # jawaban model kecil dibuat ringkas supaya cepat (sekitar 28 token/detik)

GEN_PROMPT = """Permintaan pengguna:
{question}

Jawab dengan format PERSIS seperti ini:

PENJELASAN:
<1-3 kalimat, dalam bahasa yang sama dengan permintaan pengguna>

```python
# SOLUSI: hanya import, konstanta, dan fungsi/class.
# Tanpa print(), tanpa input(), tanpa kode yang langsung berjalan saat file dijalankan.
```

```python
# TES: 5-8 baris assert, masing-masing SATU baris, memanggil fungsi di atas.
assert nama_fungsi(...) == ...
```

Aturan tes:
- Cakup kasus normal, kasus tepi, dan input yang tidak valid.
- Nilai harapan harus benar menurut PERMINTAAN PENGGUNA dan pengetahuan dunia nyata, bukan menurut kodemu.

Jika permintaan BUKAN untuk kode Python yang bisa diuji dengan assert (misalnya SQL, HTML, JavaScript,
konfigurasi, perintah terminal, desain arsitektur, atau penjelasan konsep), balas HANYA dengan: {not_testable}"""

TESTER_PROMPT = """Kamu adalah QA engineer. Seorang programmer lain akan menulis kode Python untuk permintaan ini:

{question}

Tugasmu: tentukan SATU fungsi utama yang harus dibuat, lalu tulis tes untuk fungsi itu.
Kamu TIDAK melihat kodenya. Tulis tes berdasarkan permintaan pengguna dan pengetahuan dunia nyata
(format resmi, aturan umum, kasus yang sering dipakai orang).

Format jawaban PERSIS:
SIGNATURE: def nama_fungsi(parameter: tipe) -> tipe

```python
assert nama_fungsi(...) == ...
```

Aturan tes:
- 8-12 baris assert, masing-masing SATU baris, hanya memanggil fungsi di SIGNATURE.
- Cakup: beberapa bentuk input sah yang umum dipakai, kasus tepi, dan beberapa input tidak sah.
- Hanya tes yang jawabannya PASTI benar dan tidak diperdebatkan. Hindari detail yang meragukan.
- Hanya memakai library standar Python.

Jika permintaan BUKAN untuk kode Python yang bisa diuji dengan assert (misalnya SQL, HTML, JavaScript,
konfigurasi, perintah terminal, desain arsitektur, atau penjelasan konsep), balas HANYA dengan: {not_testable}"""

CODER_PROMPT = """Permintaan pengguna:
{question}

Tulis fungsi dengan signature PERSIS ini:
{signature}

Jawab dengan format:

PENJELASAN:
<1-3 kalimat, dalam bahasa yang sama dengan permintaan pengguna>

```python
<solusi lengkap: import, konstanta, dan fungsi. Tanpa print(), tanpa input(), tanpa kode yang langsung berjalan>
```

Pikirkan semua bentuk input yang wajar di dunia nyata, bukan hanya satu bentuk."""

HEAL_PROMPT = """Permintaan pengguna:
{question}

SOLUSI SAAT INI:
```python
{code}
```

TES (TERKUNCI, tidak boleh diubah):
```python
{tests}
```

TES YANG GAGAL:
{failures}
{repeat_note}
Perbaiki SOLUSI supaya semua tes lulus dan sesuai permintaan pengguna. JANGAN mengubah tes.
Jawab dengan format:

PENJELASAN:
<1-3 kalimat, dalam bahasa yang sama dengan permintaan pengguna, tentang solusi akhir>

```python
<isi LENGKAP solusi yang sudah diperbaiki, tanpa print/input/kode yang langsung berjalan>
```"""

# Dijalankan di sandbox: import solusi, lalu jalankan setiap assert satu per satu
TEST_RUNNER = r'''
import ast, json, sys
out = {"results": [], "import_error": None}
try:
    import solution
    ns = dict(vars(solution))
except Exception as e:
    out["import_error"] = f"{type(e).__name__}: {e}"
    print("__RESULTS__" + json.dumps(out)); sys.exit(0)

src = open("tests_src.py", encoding="utf-8").read()
for node in ast.parse(src).body:
    seg = ast.get_source_segment(src, node) or ""
    if not isinstance(node, ast.Assert):
        try:
            exec(compile(ast.Module([node], []), "tests", "exec"), ns)
        except Exception as e:
            out["results"].append({"test": seg, "passed": False, "detail": f"{type(e).__name__}: {e}"})
        continue
    try:
        t = node.test
        if isinstance(t, ast.Compare) and len(t.ops) == 1 and isinstance(t.ops[0], ast.Eq):
            got = eval(compile(ast.Expression(t.left), "tests", "eval"), ns)
            want = eval(compile(ast.Expression(t.comparators[0]), "tests", "eval"), ns)
            ok = got == want
            detail = "" if ok else f"seharusnya {want!r}, dapat {got!r}"
        else:
            ok = bool(eval(compile(ast.Expression(t), "tests", "eval"), ns))
            detail = "" if ok else "kondisi bernilai False"
        out["results"].append({"test": seg, "passed": ok, "detail": detail})
    except Exception as e:
        out["results"].append({"test": seg, "passed": False, "detail": f"{type(e).__name__}: {e}"})
print("__RESULTS__" + json.dumps(out, default=repr))
'''


class VerifyRequest(BaseModel):
    question: str
    max_attempts: int = Field(4, ge=1, le=6)


# ---------------------------------------------------------------- parsing jawaban model
def python_blocks(text: str) -> list[str]:
    return [b.strip() for b in re.findall(r"```(?:python|py)?[^\n]*\n(.*?)```", text or "", re.DOTALL)]


def is_test_block(block: str) -> bool:
    lines = [l.strip() for l in block.splitlines() if l.strip() and not l.strip().startswith("#")]
    return bool(lines) and sum(l.startswith("assert") for l in lines) >= max(1, len(lines) // 2)


def explanation_of(text: str) -> str:
    m = re.search(r"PENJELASAN:\s*(.*?)(?:```|$)", text or "", re.DOTALL | re.IGNORECASE)
    return (m.group(1).strip() if m else "").strip()


def clean_tests(block: str) -> str:
    """Ambil hanya baris assert yang valid (maks. MAX_TESTS) + import yang dibutuhkan."""
    keep = []
    for line in block.splitlines():
        s = line.strip()
        if s.startswith("assert") or s.startswith("import ") or s.startswith("from "):
            try:
                ast.parse(s)
                keep.append(s)
            except SyntaxError:
                pass
    asserts = [l for l in keep if l.startswith("assert")][:MAX_TESTS]
    imports = [l for l in keep if not l.startswith("assert")]
    return "\n".join(imports + asserts)


def strip_top_level_runs(code: str) -> str:
    """Buang print()/input() di level atas dan blok if __name__ == '__main__' supaya solusi aman di-import."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return code
    lines = code.splitlines()
    drop = set()
    for node in tree.body:
        is_main = (isinstance(node, ast.If) and isinstance(node.test, ast.Compare)
                   and isinstance(node.test.left, ast.Name) and node.test.left.id == "__name__")
        is_call = isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
        if is_main or is_call:
            drop.update(range(node.lineno - 1, node.end_lineno))
    return "\n".join(l for i, l in enumerate(lines) if i not in drop).rstrip() + "\n"


# ---------------------------------------------------------------- eksekusi tes
def run_tests(code: str, tests: str) -> dict:
    res = sandbox.run_files({"solution.py": code, "tests_src.py": tests, "runner.py": TEST_RUNNER},
                            "runner.py", "", 15)
    marker = res["stdout"].rfind("__RESULTS__")
    if res["timed_out"]:
        return {"results": [], "error": "Tes melebihi 15 detik (kemungkinan perulangan tanpa akhir)."}
    if marker == -1:
        return {"results": [], "error": (res["stderr"] or res["stdout"] or "Tidak ada output")[-500:]}
    data = json.loads(res["stdout"][marker + len("__RESULTS__"):].strip())
    if data.get("import_error"):
        return {"results": [], "error": f"Solusi gagal di-import: {data['import_error']}"}
    return {"results": data["results"], "error": None}


def failure_signature(run: dict) -> tuple:
    if run["error"]:
        return (run["error"][:120],)
    return tuple(sorted(r["test"] for r in run["results"] if not r["passed"]))


def runnable_file(code: str, tests: str) -> str:
    """
    File untuk Workspace: solusi + contoh pemakaian.
    Saat Run Code, setiap tes dicetak sebagai contoh: input -> hasil, beserta tanda sesuai/tidak.
    """
    calls = []
    for node in ast.parse(tests).body:
        if (isinstance(node, ast.Assert) and isinstance(node.test, ast.Compare)
                and len(node.test.ops) == 1 and isinstance(node.test.ops[0], ast.Eq)):
            calls.append((ast.unparse(node.test.left), ast.unparse(node.test.comparators[0])))
    imports = [l for l in tests.splitlines() if l.startswith(("import ", "from "))]
    if not calls:
        body = "\n".join("    " + l for l in tests.splitlines())
        return (f"{code.rstrip()}\n\n\nif __name__ == \"__main__\":\n{body}\n"
                f"    print(\"Semua tes lulus\")\n")
    func = calls[0][0].split("(")[0]
    rows = ",\n".join(f"        ({c!r}, lambda: {c}, {w})" for c, w in calls)
    head = ("\n".join("    " + l for l in imports) + "\n") if imports else ""
    return f"""{code.rstrip()}


if __name__ == "__main__":
{head}    # Contoh pemakaian (sekaligus tes yang dipakai Prometheus untuk memverifikasi kode ini)
    contoh = [
{rows},
    ]
    print("Contoh pemakaian {func}:\\n")
    sesuai = 0
    for teks, panggil, harapan in contoh:
        hasil = panggil()
        cocok = hasil == harapan
        sesuai += cocok
        print(f"  {{'✓' if cocok else '✗'}} {{teks:<45}} -> {{hasil!r}}" + ("" if cocok else f"  (seharusnya {{harapan!r}})"))
    print(f"\\n{{sesuai}}/{{len(contoh)}} sesuai harapan")
"""


# ---------------------------------------------------------------- panggilan model
async def ask_small(client: httpx.AsyncClient, prompt: str, temperature: float) -> str:
    r = await client.post(f"{agent_mod.H200_URL}/v1/generate", json={
        "prompt": prompt, "system_prompt": SYSTEM_PROMPT, "temperature": temperature, "max_tokens": SMALL_MAX_TOKENS})
    r.raise_for_status()
    return r.json().get("response", "")


async def ask_big(client: httpx.AsyncClient, prompt: str) -> str:
    r = await client.post(agent_mod.GROQ_URL, headers={"Authorization": f"Bearer {agent_mod.groq_key()}"}, json={
        "model": agent_mod.GROQ_MODEL, "temperature": 0.2, "max_tokens": 6000,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": prompt}]})
    if r.status_code >= 400:
        raise RuntimeError(f"Groq {r.status_code}: {r.text[:200]}")
    return r.json()["choices"][0]["message"].get("content") or ""


# ---------------------------------------------------------------- endpoint
@router.post("/code")
async def verify_code(req: VerifyRequest):
    started = time.perf_counter()
    models_used: list[str] = []
    async with httpx.AsyncClient(timeout=180.0) as client:
        if agent_mod.groq_key():
            # 0. PENGUJI terpisah (model besar): nama fungsi + tes, tanpa melihat kode
            try:
                spec = await ask_big(client, TESTER_PROMPT.format(question=req.question, not_testable=NOT_TESTABLE))
            except Exception:
                return {"status": "not_verifiable"}
            tests_by = agent_mod.ESCALATION_NAME
            if NOT_TESTABLE in spec[:200]:
                return {"status": "not_verifiable"}
            sig = re.search(r"SIGNATURE:\s*(def\s+\w+\s*\(.*?\)\s*(?:->\s*[^\n]+)?)", spec)
            test_blocks = [b for b in python_blocks(spec) if is_test_block(b)]
            tests = clean_tests(test_blocks[0]) if test_blocks else ""
            if not sig or not tests:
                return {"status": "not_verifiable"}
            signature = sig.group(1).strip().rstrip(":")

            # 1. PROGRAMMER (model kecil): tulis solusi tanpa melihat tes
            first = await ask_small(client, CODER_PROMPT.format(question=req.question, signature=signature), 0.2)
            models_used.append(agent_mod.MODEL_NAME)
            code_blocks = [b for b in python_blocks(first) if not is_test_block(b)]
            if not code_blocks:
                return {"status": "not_verifiable"}
        else:
            # Tanpa GROQ_API_KEY: model kecil menulis solusi + tes sendiri (kurang bisa dipercaya)
            first = await ask_small(client, GEN_PROMPT.format(question=req.question, not_testable=NOT_TESTABLE), 0.2)
            models_used.append(agent_mod.MODEL_NAME)
            tests_by = agent_mod.MODEL_NAME
            if NOT_TESTABLE in first[:200]:
                return {"status": "not_verifiable"}
            blocks = python_blocks(first)
            test_blocks = [b for b in blocks if is_test_block(b)]
            code_blocks = [b for b in blocks if not is_test_block(b)]
            tests = clean_tests(test_blocks[0]) if test_blocks else ""
            if not code_blocks or not tests:
                return {"status": "not_verifiable"}
        code = strip_top_level_runs(code_blocks[0])
        explanation = explanation_of(first)

        run = await run_in_threadpool(run_tests, code, tests)
        best = {"code": code, "explanation": explanation, "run": run,
                "passed": sum(r["passed"] for r in run["results"])}

        last_sig, repeated, escalated = failure_signature(run), 0, False
        attempt = 1
        while attempt < req.max_attempts and (run["error"] or not all(r["passed"] for r in run["results"])):
            if time.perf_counter() - started > DEADLINE_SEC:
                break
            attempt += 1
            # Model kecil sudah gagal sekali -> langsung pakai model besar (cepat di Groq)
            if not escalated and agent_mod.groq_key():
                escalated = True
            if run["error"]:
                failures = f"- {run['error']}"
            else:
                failures = "\n".join(f"- {r['test']}  ->  {r['detail']}" for r in run["results"] if not r["passed"])
            prompt = HEAL_PROMPT.format(
                question=req.question, code=code, tests=tests, failures=failures,
                repeat_note=("\nPERINGATAN: perbaikan sebelumnya tidak mengubah hasil. Tulis ulang solusinya.\n"
                             if repeated >= 1 and not escalated else ""))
            try:
                if escalated:
                    answer = await ask_big(client, prompt)
                    models_used.append(agent_mod.ESCALATION_NAME)
                else:
                    answer = await ask_small(client, prompt, 0.5 if repeated >= 1 else 0.2)
                    models_used.append(agent_mod.MODEL_NAME)
            except Exception:
                break
            new_blocks = [b for b in python_blocks(answer) if not is_test_block(b)]
            if not new_blocks:
                continue
            code = strip_top_level_runs(new_blocks[0])
            explanation = explanation_of(answer) or explanation
            run = await run_in_threadpool(run_tests, code, tests)
            passed = sum(r["passed"] for r in run["results"])
            if passed >= best["passed"]:
                best = {"code": code, "explanation": explanation, "run": run, "passed": passed}
            sig = failure_signature(run)
            repeated = repeated + 1 if sig == last_sig else 0
            last_sig = sig

    total = len(best["run"]["results"]) or len([l for l in tests.splitlines() if l.startswith("assert")])
    all_ok = not best["run"]["error"] and best["passed"] == total and total > 0
    return {
        "status": "verified" if all_ok else "partial",
        "explanation": best["explanation"],
        "code": best["code"],
        "tests": tests,
        "runnable": runnable_file(best["code"], tests),
        "passed": best["passed"],
        "total": total,
        "failures": [{"test": r["test"], "detail": r["detail"]} for r in best["run"]["results"] if not r["passed"]]
                    + ([{"test": "-", "detail": best["run"]["error"]}] if best["run"]["error"] else []),
        "attempts": attempt,
        "tests_by": tests_by,
        "independent_tests": tests_by != agent_mod.MODEL_NAME,
        "models_used": models_used,
        "duration_ms": round((time.perf_counter() - started) * 1000),
    }