"""
Autonomous Integration Agent.

Alur:
  1. RETRIEVE  - ambil bagian dokumentasi API yang relevan dari Qdrant (RAG)
  2. GENERATE  - model H200 menulis bnd_client.py sesuai dokumentasi + kontrak
  3. TEST      - jalankan acceptance test sungguhan terhadap mock server BND
  4. HEAL      - kalau ada test gagal, model membaca hasil test dan memperbaiki kode
  Ulangi 2-4 sampai semua test lulus atau batas percobaan habis.

Setiap langkah dikirim langsung ke frontend (streaming NDJSON) supaya prosesnya bisa ditonton.
"""
import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

import httpx
from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app.api.v1 import rag
from app.api.v1 import bnd_mock
from app.api.v1 import kirimcepat_mock

# Baca file .env (GROQ_API_KEY, dst.) kalau python-dotenv terpasang
try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

router = APIRouter()
H200_URL = os.getenv("H200_ENDPOINT", "http://172.22.44.41:8001")
SELF_BASE_URL = os.getenv("SELF_BASE_URL", "http://127.0.0.1:8000")
MODEL_NAME = os.getenv("PROMETHEUS_MODEL_NAME", "Prometheus-7B (LoRA, H200)")

# Model cascade: model kecil (H200) dipakai dulu; model besar hanya saat model kecil macet.
GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b")
ESCALATION_NAME = f"{GROQ_MODEL} (Groq)"
SYSTEM_PROMPT = ("You are PROMETHEUS, an autonomous software engineer. You integrate third-party APIs by "
                 "following their documentation exactly. Output complete, runnable Python code.")


def groq_key() -> str:
    return os.getenv("GROQ_API_KEY", "").strip()

# Kueri untuk mengambil bagian dokumentasi yang dibutuhkan integrasi transfer
RETRIEVAL_QUERIES = [
    "autentikasi OAuth access token client credentials",
    "header wajib X-Signature HMAC string-to-sign timestamp",
    "endpoint transfer field partner_reference_no amount idempotency",
    "kode error BND",
]

CONTRACT = """KONTRAK FILE (wajib diikuti persis):
- Nama file: bnd_client.py. Hanya boleh memakai library `requests` dan library standar Python.
- Baca konfigurasi dari environment variable:
    BND_BASE_URL, BND_CLIENT_ID, BND_CLIENT_SECRET, BND_PARTNER_ID
  (BND_BASE_URL sudah termasuk prefix, endpoint ditambahkan di belakangnya, contoh: BND_BASE_URL + "/v2/transfers").
- Fungsi wajib:
    get_access_token() -> str
        Meminta access token ke endpoint token sesuai dokumentasi dan mengembalikan string token.
    create_transfer(source_account: str, beneficiary_account: str, amount: int, remark: str, partner_reference_no: str) -> dict
        Melakukan transfer sesuai dokumentasi (semua header wajib, signature, Idempotency-Key baru setiap panggilan).
        SELALU mengembalikan isi JSON respons sebagai dict, baik sukses maupun error. JANGAN raise exception untuk HTTP error.
- Jangan menjalankan apa pun saat file di-import (tidak ada kode di level atas selain import, konstanta, dan fungsi)."""

SKELETON = '''# file: bnd_client.py
import base64
import hashlib
import hmac
import json
import os
import uuid
from datetime import datetime, timedelta, timezone

import requests

BASE_URL = os.environ["BND_BASE_URL"]
CLIENT_ID = os.environ["BND_CLIENT_ID"]
CLIENT_SECRET = os.environ["BND_CLIENT_SECRET"]
PARTNER_ID = os.environ["BND_PARTNER_ID"]


def get_access_token() -> str:
    # TODO: minta token ke endpoint token sesuai dokumentasi, kembalikan string access_token
    ...


def sign(method: str, path: str, raw_body: str, timestamp: str) -> str:
    # TODO: buat X-Signature sesuai aturan string-to-sign di dokumentasi
    ...


def create_transfer(source_account: str, beneficiary_account: str, amount: int,
                    remark: str, partner_reference_no: str) -> dict:
    # Ikuti URUTAN langkah ini (setiap variabel dibuat dulu sebelum dipakai):
    # 1. token = get_access_token()
    # 2. body = dict berisi field transfer sesuai dokumentasi
    # 3. raw_body = string JSON dari body (string inilah yang di-hash DAN dikirim)
    # 4. timestamp = waktu sekarang dalam format X-Timestamp sesuai dokumentasi
    # 5. signature = sign("POST", path_endpoint_sesuai_dokumentasi, raw_body, timestamp)
    # 6. headers = dict berisi SEMUA header wajib (Authorization, X-Timestamp, X-Signature, ...)
    # 7. response = requests.post(BASE_URL + "/v2/transfers", headers=headers, ...)
    # 8. return response.json()  (baik sukses maupun error, jangan raise)
    ...
'''

REQUIRED_FUNCTIONS = ["get_access_token", "create_transfer"]

ACCEPTANCE_TESTS = r'''
import json, os, sys, uuid, traceback
results = []

def where_in_client(exc):
    """Cari baris di bnd_client.py tempat error terjadi, lengkap dengan 2 baris sebelum/sesudahnya."""
    frames = [f for f in traceback.extract_tb(exc.__traceback__) if f.filename.endswith("bnd_client.py")]
    if not frames:
        return ""
    f = frames[-1]
    try:
        lines = open("bnd_client.py", encoding="utf-8").read().splitlines()
    except Exception:
        return f" | lokasi: bnd_client.py baris {f.lineno}, fungsi {f.name}()"
    start, end = max(1, f.lineno - 2), min(len(lines), f.lineno + 2)
    snippet = "\n".join(f"{'>>' if i == f.lineno else '  '} {i}: {lines[i-1]}" for i in range(start, end + 1))
    return f" | lokasi: bnd_client.py baris {f.lineno}, di fungsi {f.name}():\n{snippet}"

def record(name, fn):
    try:
        fn()
        results.append({"name": name, "passed": True, "detail": ""})
    except AssertionError as e:
        results.append({"name": name, "passed": False, "detail": str(e)[:700]})
    except Exception as e:
        results.append({"name": name, "passed": False,
                        "detail": (f"{type(e).__name__}: {e}" + where_in_client(e))[:900]})

try:
    import bnd_client
except Exception as e:
    detail = f"Gagal import bnd_client.py -> {type(e).__name__}: {e}"
    for n in ["token", "transfer_sukses", "referensi_duplikat", "batas_nominal"]:
        results.append({"name": n, "passed": False, "detail": detail[:600]})
    print("__RESULTS__" + json.dumps(results)); sys.exit(0)

def ref():
    return "TEST" + uuid.uuid4().hex[:12].upper()

def t_token():
    tok = bnd_client.get_access_token()
    assert isinstance(tok, str) and len(tok) > 10, f"get_access_token() harus mengembalikan string token, dapat: {tok!r}"

def t_transfer():
    r = bnd_client.create_transfer("1234567890", "9876543210", 2500000, "Tes integrasi", ref())
    assert isinstance(r, dict), f"create_transfer() harus mengembalikan dict, dapat: {type(r).__name__}"
    assert r.get("status") == "PENDING" and r.get("transfer_id"), f"Transfer Rp 2.500.000 seharusnya diterima (status PENDING). Respons server: {r}"

def t_duplicate():
    rf = ref()
    first = bnd_client.create_transfer("1234567890", "9876543210", 50000, "Tes duplikat 1", rf)
    assert first.get("status") == "PENDING", f"Transfer pertama seharusnya diterima. Respons server: {first}"
    second = bnd_client.create_transfer("1234567890", "9876543210", 50000, "Tes duplikat 2", rf)
    assert second.get("error_code") == "BND-409-06", f"Referensi yang sama dengan Idempotency-Key baru harus ditolak BND-409-06. Respons server: {second}"

def t_limit():
    r = bnd_client.create_transfer("1234567890", "9876543210", 150000000, "Tes batas", ref())
    assert r.get("error_code") == "BND-422-09", f"Nominal Rp 150.000.000 harus ditolak BND-422-09 dan dikembalikan sebagai dict. Respons: {r}"

record("token", t_token)
record("transfer_sukses", t_transfer)
record("referensi_duplikat", t_duplicate)
record("batas_nominal", t_limit)
print("__RESULTS__" + json.dumps(results))
'''


# =====================================================================================
# SKENARIO 2: KirimCepat Logistics API v1.4 (aturan sengaja berbeda dari BND)
# =====================================================================================
KC_RETRIEVAL_QUERIES = [
    "kredensial header X-Api-Key X-Client-Id",
    "tanda tangan X-Signature HMAC string-to-sign X-Request-Time",
    "aturan berat weight_grams kelipatan 100 kode pos",
    "endpoint rates shipments tracking request response",
    "kode error KC",
]

KC_CONTRACT = """KONTRAK FILE (wajib diikuti persis):
- Nama file: kirimcepat_client.py. Hanya boleh memakai library `requests` dan library standar Python.
- Baca konfigurasi dari environment variable:
    KC_BASE_URL, KC_CLIENT_ID, KC_API_KEY, KC_API_SECRET
  (KC_BASE_URL sudah termasuk prefix /v1, endpoint ditambahkan di belakangnya, contoh: KC_BASE_URL + "/rates").
- Fungsi wajib:
    get_rate(origin_postal_code: str, destination_postal_code: str, weight_kg: float, service: str) -> dict
        Menghitung ongkos kirim sesuai dokumentasi. Berat diterima dalam KILOGRAM, ubah sesuai aturan dokumentasi.
    create_shipment(reference: str, sender: dict, receiver: dict, weight_kg: float, service: str) -> dict
        Membuat pengiriman sesuai dokumentasi. sender/receiver berisi name, phone, address, postal_code.
    track_shipment(awb: str) -> dict
        Melacak paket sesuai dokumentasi.
  Ketiga fungsi SELALU mengembalikan isi JSON respons sebagai dict, baik sukses maupun error. JANGAN raise exception untuk HTTP error.
- Jangan menjalankan apa pun saat file di-import (tidak ada kode di level atas selain import, konstanta, dan fungsi)."""

KC_SKELETON = """# file: kirimcepat_client.py
import hashlib
import hmac
import json
import math
import os
import time

import requests

BASE_URL = os.environ["KC_BASE_URL"]
CLIENT_ID = os.environ["KC_CLIENT_ID"]
API_KEY = os.environ["KC_API_KEY"]
API_SECRET = os.environ["KC_API_SECRET"]


def signed_headers(raw_body: str) -> dict:
    # TODO: buat semua header wajib + X-Signature sesuai aturan tanda tangan di dokumentasi
    ...


def to_weight_grams(weight_kg: float) -> int:
    # TODO: ubah kilogram ke format berat yang diminta dokumentasi
    ...


def get_rate(origin_postal_code: str, destination_postal_code: str, weight_kg: float, service: str) -> dict:
    # TODO: POST ke endpoint ongkos kirim. Kirim raw_body yang SAMA dengan yang ditandatangani. Kembalikan response.json().
    ...


def create_shipment(reference: str, sender: dict, receiver: dict, weight_kg: float, service: str) -> dict:
    # TODO: POST ke endpoint pengiriman. Kembalikan response.json() (sukses maupun error, jangan raise).
    ...


def track_shipment(awb: str) -> dict:
    # TODO: GET ke endpoint pelacakan (tetap wajib header dan tanda tangan). Kembalikan response.json().
    ...
"""

KC_TESTS_BODY = r"""
SENDER = {"name": "Toko Prometheus", "phone": "081234567890", "address": "Jl. Merdeka 1", "postal_code": "10110"}
RECEIVER = {"name": "Budi", "phone": "081298765432", "address": "Jl. Asia Afrika 5", "postal_code": "40111"}

def ref():
    return "ORD-" + uuid.uuid4().hex[:10].upper()

def t_rate():
    r = kirimcepat_client.get_rate("10110", "40111", 1.25, "REG")
    assert isinstance(r, dict), f"get_rate() harus mengembalikan dict, dapat: {type(r).__name__}"
    assert r.get("weight_grams") == 1300 and r.get("price") == 18000, f"Ongkir 1,25 kg REG seharusnya diterima (weight_grams 1300, price 18000). Respons server: {r}"

def t_bad_service():
    r = kirimcepat_client.get_rate("10110", "40111", 1.0, "KILAT")
    assert isinstance(r, dict) and r.get("error_code") == "KC-422-05", f"Layanan KILAT harus ditolak KC-422-05 dan dikembalikan sebagai dict. Respons server: {r}"

SHIPMENT = {}

def t_create():
    r = kirimcepat_client.create_shipment(ref(), SENDER, RECEIVER, 0.4, "EXP")
    assert isinstance(r, dict), f"create_shipment() harus mengembalikan dict, dapat: {type(r).__name__}"
    assert r.get("status") == "CREATED" and r.get("awb"), f"Pengiriman 0,4 kg EXP seharusnya dibuat (status CREATED). Respons server: {r}"
    SHIPMENT["awb"] = r["awb"]

def t_duplicate():
    rf = ref()
    first = kirimcepat_client.create_shipment(rf, SENDER, RECEIVER, 1.0, "REG")
    assert first.get("status") == "CREATED", f"Pengiriman pertama seharusnya dibuat. Respons server: {first}"
    second = kirimcepat_client.create_shipment(rf, SENDER, RECEIVER, 1.0, "REG")
    assert second.get("error_code") == "KC-409-02", f"reference yang sama harus ditolak KC-409-02. Respons server: {second}"

def t_track():
    awb = SHIPMENT.get("awb")
    if not awb:
        r0 = kirimcepat_client.create_shipment(ref(), SENDER, RECEIVER, 0.4, "EXP")
        awb = r0.get("awb")
        assert awb, f"Tidak bisa membuat pengiriman untuk dilacak. Respons server: {r0}"
    r = kirimcepat_client.track_shipment(awb)
    assert isinstance(r, dict), f"track_shipment() harus mengembalikan dict, dapat: {type(r).__name__}"
    assert r.get("awb") == awb and r.get("status") == "CREATED" and r.get("history"), f"Pelacakan AWB {awb} seharusnya berhasil (status CREATED + history). Respons server: {r}"

record("ongkir_reguler", t_rate)
record("layanan_tidak_valid", t_bad_service)
record("buat_pengiriman", t_create)
record("referensi_duplikat", t_duplicate)
record("lacak_paket", t_track)
print("__RESULTS__" + json.dumps(results))
"""


def make_harness(module: str, test_names: list[str], body: str) -> str:
    """Kerangka test (catat hasil + lokasi error) yang sama untuk semua skenario."""
    head = ACCEPTANCE_TESTS.split("def ref():")[0]
    head = head.replace("bnd_client", module)
    head = head.replace('["token", "transfer_sukses", "referensi_duplikat", "batas_nominal"]', repr(test_names))
    return head + body.lstrip("\n")


KC_TEST_NAMES = ["ongkir_reguler", "layanan_tidak_valid", "buat_pengiriman", "referensi_duplikat", "lacak_paket"]

# Contoh pemakaian yang dijalankan tombol Run Code di Workspace untuk file hasil agen.
# Setiap langkah dicatat (label, sesuai harapan atau tidak, ringkasan, respons lengkap),
# lalu dikirim sebagai satu baris "__DEMO__{json}" supaya Workspace bisa menampilkannya rapi.
DEMO_HELPER = """
import json, sys, time, traceback
STEPS = []
_T0 = time.perf_counter()

def step(label, call, check, summarize, expected):
    try:
        resp = call()
    except Exception as e:
        STEPS.append({"label": label, "ok": False, "summary": f"{type(e).__name__}: {e}", "response": traceback.format_exc()[-800:]})
        print(f"  ✗  {label}: {type(e).__name__}: {e}")
        return None
    try:
        ok = bool(check(resp))
    except Exception:
        ok = False
    summary = summarize(resp) if ok else f"seharusnya {expected}, dapat: {resp}"
    STEPS.append({"label": label, "ok": ok, "summary": str(summary)[:300],
                  "response": json.dumps(resp, indent=2, ensure_ascii=False, default=str)})
    print(f"  {'✓' if ok else '✗'}  {label}: {summary}")
    return resp

def finish():
    sys.stdout.flush()
    print("__DEMO__" + json.dumps({"steps": STEPS, "duration_ms": round((time.perf_counter() - _T0) * 1000)}, ensure_ascii=False))
"""

BND_DEMO = DEMO_HELPER + """
import uuid
import bnd_client

def rp(n):
    return "Rp " + f"{n:,}".replace(",", ".")

step("Minta access token", bnd_client.get_access_token,
     lambda t: isinstance(t, str) and len(t) > 10,
     lambda t: f"token diterima ({len(t)} karakter)", "string token")
step("Transfer " + rp(50000),
     lambda: bnd_client.create_transfer("1234567890", "9876543210", 50000, "Demo dari Workspace", "DEMO" + uuid.uuid4().hex[:10].upper()),
     lambda r: r.get("status") == "PENDING",
     lambda r: f"{r.get('status')} · {r.get('transfer_id')}", "status PENDING")
step("Transfer " + rp(150000000),
     lambda: bnd_client.create_transfer("1234567890", "9876543210", 150000000, "Demo batas", "DEMO" + uuid.uuid4().hex[:10].upper()),
     lambda r: r.get("error_code") == "BND-422-09",
     lambda r: "ditolak BND-422-09 (melebihi batas, sesuai aturan)", "ditolak BND-422-09")

# --- Fitur tambahan (kalau ada): verifikasi webhook ---
# Dicari fungsi publik yang namanya mengandung "webhook". Notifikasi asli harus diterima, yang palsu harus ditolak.
import hashlib, hmac, inspect
WH_SECRET = "demo-webhook-secret"
wh_funcs = [getattr(bnd_client, n) for n in dir(bnd_client)
            if "webhook" in n.lower() and not n.startswith("_") and callable(getattr(bnd_client, n))]
if wh_funcs:
    fn = wh_funcs[0]
    # Pastikan fungsi memakai secret demo, apa pun nama variabelnya
    for name in dir(bnd_client):
        val = getattr(bnd_client, name)
        if "webhook" in name.lower() and "secret" in name.lower() and isinstance(val, (str, bytes, type(None))):
            setattr(bnd_client, name, WH_SECRET.encode() if isinstance(val, bytes) else WH_SECRET)
    body = '{"event":"transfer.completed","transfer_id":"TRF-DEMO-0001","status":"SUCCESS"}'
    real_sig = hmac.new(WH_SECRET.encode(), body.encode(), hashlib.sha256).hexdigest()

    def call_webhook(signature):
        args = []
        for p in inspect.signature(fn).parameters.values():
            n = p.name.lower()
            if "body" in n or "payload" in n or "raw" in n:
                args.append(body)
            elif "sig" in n:
                args.append(signature)
            elif "secret" in n:
                args.append(WH_SECRET)
            elif p.default is not inspect.Parameter.empty:
                break
            else:
                args.append(body)
        return fn(*args)

    step("Notifikasi webhook asli", lambda: call_webhook(real_sig),
         lambda r: r is True, lambda r: "diterima (tanda tangan cocok)", "True")
    step("Notifikasi webhook palsu", lambda: call_webhook("0" * 64),
         lambda r: r is False, lambda r: "ditolak (tanda tangan tidak cocok)", "False")
finish()
"""

KC_DEMO = DEMO_HELPER + """
import uuid
import kirimcepat_client as kc

SENDER = {"name": "Toko Prometheus", "phone": "081234567890", "address": "Jl. Merdeka 1", "postal_code": "10110"}
RECEIVER = {"name": "Budi", "phone": "081298765432", "address": "Jl. Asia Afrika 5", "postal_code": "40111"}

def rp(n):
    return "Rp " + f"{n:,}".replace(",", ".")

step("Cek ongkir 1,25 kg REG", lambda: kc.get_rate("10110", "40111", 1.25, "REG"),
     lambda r: r.get("weight_grams") == 1300 and r.get("price") == 18000,
     lambda r: f"{rp(r['price'])} · {r['weight_grams']} gram · {r.get('etd_days')} hari", "1300 gram, Rp 18.000")
ship = step("Buat pengiriman 0,4 kg EXP",
            lambda: kc.create_shipment("DEMO-" + uuid.uuid4().hex[:8].upper(), SENDER, RECEIVER, 0.4, "EXP"),
            lambda r: r.get("status") == "CREATED" and r.get("awb"),
            lambda r: f"CREATED · AWB {r['awb']} · {rp(r.get('price', 0))}", "status CREATED")
if ship and ship.get("awb"):
    step("Lacak paket " + ship["awb"], lambda: kc.track_shipment(ship["awb"]),
         lambda r: r.get("status") == "CREATED" and r.get("history"),
         lambda r: f"{r['status']} · {len(r['history'])} riwayat", "status CREATED + riwayat")
finish()
"""

SCENARIOS = {
    "bnd": {
        "title": "BND Open Banking: transfer bank",
        "default_task": "Integrasikan endpoint transfer BND sesuai dokumentasi.",
        "doc": "BND_Open_Banking_API_v2.3_Documentation.pdf",
        "client_file": "bnd_client.py",
        "queries": RETRIEVAL_QUERIES,
        "contract": CONTRACT,
        "skeleton": SKELETON,
        "required": REQUIRED_FUNCTIONS,
        "key_function": "create_transfer",
        "tests": ACCEPTANCE_TESTS,
        "test_count": 4,
        "demo": BND_DEMO,
        "env": lambda: {
            "BND_BASE_URL": f"{SELF_BASE_URL}{bnd_mock.PATH_PREFIX}",
            "BND_CLIENT_ID": bnd_mock.CLIENT_ID,
            "BND_CLIENT_SECRET": bnd_mock.CLIENT_SECRET,
            "BND_PARTNER_ID": bnd_mock.PARTNER_ID,
            # dipakai contoh pemakaian untuk fitur verifikasi webhook (kalau ada)
            "BND_WEBHOOK_SECRET": "demo-webhook-secret",
            "WEBHOOK_SECRET": "demo-webhook-secret",
        },
        "hints": ("- endpoint token, format Authorization Basic, dan grant_type\n"
                  "- semua header wajib, format X-Timestamp, dan aturan string-to-sign\n"
                  "- body yang di-hash untuk signature harus identik byte-per-byte dengan body yang dikirim"),
    },
    "kirimcepat": {
        "title": "KirimCepat Logistics: ongkir, pengiriman, lacak",
        "default_task": "Integrasikan API KirimCepat: cek ongkos kirim, buat pengiriman, dan lacak paket sesuai dokumentasi.",
        "doc": "KirimCepat_Logistics_API_v1.4_Documentation.pdf",
        "client_file": "kirimcepat_client.py",
        "queries": KC_RETRIEVAL_QUERIES,
        "contract": KC_CONTRACT,
        "skeleton": KC_SKELETON,
        "required": ["get_rate", "create_shipment", "track_shipment"],
        "key_function": "create_shipment",
        "tests": make_harness("kirimcepat_client", KC_TEST_NAMES, KC_TESTS_BODY),
        "test_count": 5,
        "demo": KC_DEMO,
        "env": lambda: {
            "KC_BASE_URL": f"{SELF_BASE_URL}{kirimcepat_mock.PATH_PREFIX}/v1",
            "KC_CLIENT_ID": kirimcepat_mock.CLIENT_ID,
            "KC_API_KEY": kirimcepat_mock.API_KEY,
            "KC_API_SECRET": kirimcepat_mock.API_SECRET,
        },
        "hints": ("- header wajib dan cara autentikasi (perhatikan: bukan OAuth)\n"
                  "- format X-Request-Time dan aturan string-to-sign serta format X-Signature\n"
                  "- satuan dan aturan pembulatan berat, format kode pos\n"
                  "- body yang ditandatangani harus identik byte-per-byte dengan body yang dikirim"),
    },
}


class IntegrateRequest(BaseModel):
    task: str = ""                             # instruksi tambahan (opsional) dari pengguna
    scenario: str = "bnd"                      # "bnd" atau "kirimcepat"
    filename: str | None = None                # kosong = dokumen bawaan skenario
    max_attempts: int = Field(4, ge=1, le=6)


def event(kind: str, **data) -> str:
    return json.dumps({"type": kind, "ts": round(time.time() * 1000), **data}, ensure_ascii=False) + "\n"


def retrieve_docs(filename: str | None, queries: list[str]) -> list[dict]:
    seen, sections = set(), []
    for q in queries:
        for hit in rag.search_chunks_filtered(q, 3, filename):
            key = (hit["filename"], hit["page"], hit["text"][:80])
            if key not in seen:
                seen.add(key)
                sections.append(hit)
    return sections


def error_query(detail: str) -> str:
    """Ambil inti pesan error untuk dijadikan kata kunci pencarian dokumentasi."""
    m = re.search(r"'error_code':\s*'([^']+)',\s*'message':\s*'([^']+)'", detail)
    if m:
        return f"{m.group(1)} {m.group(2)}"
    return detail.split(" | lokasi:")[0].splitlines()[0][:200]


def lookup_rules_for_errors(failures: list[dict], filename: str | None) -> dict[str, list[dict]]:
    """
    Untuk setiap error unik, cari 2 potongan dokumentasi yang menjelaskan CARA memenuhi aturannya.
    - Kode error (BND-xxx-xx) dibuang dari kata kunci, supaya tidak selalu menang di tabel kode error.
    - Bagian "Kode Error" dilewati, karena tabel itu hanya mengulang arti error.
    """
    found: dict[str, list[dict]] = {}
    for f in failures:
        key = error_query(f["detail"])
        if key in found:
            continue
        query = re.sub(r"\b[A-Z]{2,4}-\d{3}-\d{2}\b", "", key).strip(" :.-")
        try:
            hits = rag.search_chunks_filtered(query or key, 5, filename)
        except Exception:
            hits = []
        useful = [h for h in hits if "kode error" not in section_title(h["text"]).lower()]
        found[key] = (useful or hits)[:2]
    return found


def section_title(text: str) -> str:
    m = re.match(r"\[Bagian: ([^\]]+)\]", text)
    return m.group(1) if m else text.strip().splitlines()[0][:60]


def extract_code(answer: str, key_function: str = "create_transfer") -> str:
    blocks = re.findall(r"```(?:python|py)?[^\n]*\n(.*?)```", answer or "", re.DOTALL)
    if not blocks:
        return (answer or "").strip()
    for b in blocks:
        if f"def {key_function}" in b:
            return b.strip()
    return max(blocks, key=len).strip()


def error_signature(failures: list[dict] | None) -> tuple:
    """Kumpulan error unik dari satu percobaan (tanpa trace_id), untuk mendeteksi error yang berulang."""
    return tuple(sorted({error_query(f["detail"]) for f in failures or []}))


def build_prompt(task: str, context: str, previous_code: str | None, failures: list[dict] | None,
                 stuck: bool = False, rules: dict[str, list[dict]] | None = None,
                 repeated: int = 0, sc: dict | None = None) -> str:
    sc = sc or SCENARIOS["bnd"]
    CONTRACT, SKELETON, client_file = sc["contract"], sc["skeleton"], sc["client_file"]
    if previous_code is None:
        return f"""TUGAS: {task}

{CONTRACT}

DOKUMENTASI API (satu-satunya sumber kebenaran):
{context}

KERANGKA FILE yang WAJIB kamu lengkapi (jangan ubah nama fungsi, JANGAN memakai class):
```python
{SKELETON}
```

Ganti setiap `...` dan TODO dengan implementasi sesuai dokumentasi. Perhatikan:
{sc["hints"]}

Tulis isi LENGKAP {client_file} dalam SATU blok ```python."""
    # Error yang sama di beberapa test cukup ditulis sekali
    grouped: dict[str, list[str]] = {}
    first_detail: dict[str, str] = {}
    for f in failures or []:
        key = error_query(f["detail"])          # error yang sama (beda trace_id) digabung
        grouped.setdefault(key, []).append(f["name"])
        first_detail.setdefault(key, re.sub(r",?\s*'trace_id':\s*'[^']*'", "", f["detail"]))
    blocks = []
    for key, names in grouped.items():
        block = f"- Test {', '.join(names)}:\n{first_detail[key]}"
        related = (rules or {}).get(key) or []
        if related:
            excerpts = "\n".join(f"  [Hal. {r['page']}] {r['text'][:900]}" for r in related)
            block += f"\n  ATURAN DOKUMENTASI YANG TERKAIT DENGAN ERROR INI:\n{excerpts}"
        blocks.append(block)
    failed = "\n\n".join(blocks)
    stuck_note = ("\nPERINGATAN: kode terakhirmu SAMA PERSIS dengan sebelumnya, sehingga test gagal dengan error yang sama. "
                  "Kamu WAJIB mengubah kode untuk mengatasi setiap error di atas.\n") if stuck else ""
    if repeated >= 1 and not stuck:
        stuck_note += (f"\nPERINGATAN: error di atas SAMA dengan percobaan sebelumnya ({repeated + 1}x berturut-turut). "
                       "Perubahanmu sebelumnya TIDAK memperbaiki penyebabnya. Jangan hanya mengubah sedikit: "
                       "tulis ulang fungsi yang error dengan mengikuti URUTAN langkah bernomor di KERANGKA FILE, "
                       "dan pastikan setiap variabel dibuat sebelum dipakai.\n")
    return f"""TUGAS: {task}

{CONTRACT}

DOKUMENTASI API:
{context}

KERANGKA FILE (struktur wajib, tanpa class):
```python
{SKELETON}
```

KODE SEBELUMNYA ({client_file}):
```python
{previous_code}
```

TEST YANG GAGAL:
{failed}
{stuck_note}
Untuk setiap error: lihat baris yang ditandai ">>" (itu baris penyebab error di kode sebelumnya),
pahami kenapa baris itu salah, cari aturan yang relevan di DOKUMENTASI, lalu perbaiki.
Contoh: jika sebuah variabel dipakai sebelum dibuat, buat variabel itu lebih dulu di baris sebelumnya. Tulis isi LENGKAP {client_file} yang sudah diperbaiki dalam SATU blok ```python."""


def run_acceptance_tests(code: str, sc: dict | None = None) -> tuple[list[dict], str]:
    sc = sc or SCENARIOS["bnd"]
    workdir = tempfile.mkdtemp(prefix="prometheus_agent_")
    try:
        with open(os.path.join(workdir, sc["client_file"]), "w", encoding="utf-8") as f:
            f.write(code)
        with open(os.path.join(workdir, "acceptance_test.py"), "w", encoding="utf-8") as f:
            f.write(sc["tests"])
        env = os.environ.copy()
        env.update(sc["env"]())
        env["PYTHONIOENCODING"] = "utf-8"
        try:
            proc = subprocess.run([sys.executable, "acceptance_test.py"], cwd=workdir, env=env,
                                  capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=40)
            out, err = proc.stdout, proc.stderr
        except subprocess.TimeoutExpired:
            return [{"name": "timeout", "passed": False, "detail": "Test melebihi 40 detik (kemungkinan request menggantung)."}], ""
        marker = out.rfind("__RESULTS__")
        if marker == -1:
            return [{"name": "runner", "passed": False, "detail": (err or out or "Tidak ada output.")[-600:]}], err
        return json.loads(out[marker + len("__RESULTS__"):].strip()), err
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def score_results(results: list[dict]) -> int:
    """
    Skor kemajuan satu percobaan, dipakai untuk memilih kode terbaik.
      - test lulus                                   = 3 poin
      - test gagal tapi server BND sudah menjawab    = 1 poin  (kode jalan, tinggal aturan API yang salah)
      - test gagal karena kode Python crash          = 0 poin  (misal UnboundLocalError, NameError)
    Jadi kode yang sampai ke server dianggap lebih maju daripada kode yang crash,
    walaupun jumlah test lulusnya sama.
    """
    total = 0
    for r in results:
        if r.get("passed"):
            total += 3
        elif "Respons" in r.get("detail", "") and "lokasi:" not in r.get("detail", ""):
            total += 1
    return total


def structure_check(code: str, required: list[str] | None = None) -> list[dict]:
    """Cek cepat sebelum test: kode bisa di-parse dan fungsi wajib ada di level modul."""
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return [{"name": "struktur", "passed": False,
                 "detail": f"SyntaxError baris {e.lineno}: {e.msg}. Pastikan kode Python valid dan tidak terpotong."}]
    top_level = {n.name for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    in_class = {f.name for n in tree.body if isinstance(n, ast.ClassDef)
                for f in n.body if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))}
    problems = []
    for fn in (required or REQUIRED_FUNCTIONS):
        if fn not in top_level:
            where = (f"'{fn}' kamu tulis sebagai method di dalam class. Pindahkan menjadi fungsi biasa di level modul (tanpa class, tanpa self)."
                     if fn in in_class else f"Fungsi '{fn}' tidak ada. Tulis fungsi ini di level modul sesuai kerangka.")
            problems.append({"name": "struktur", "passed": False, "detail": where})
    return problems


async def call_model(client: httpx.AsyncClient, prompt: str, temperature: float = 0.2) -> tuple[str, dict]:
    """Model kecil: Prometheus-7B (LoRA) di H200 kampus."""
    resp = await client.post(f"{H200_URL}/v1/generate", json={
        "prompt": prompt,
        "system_prompt": SYSTEM_PROMPT,
        "temperature": temperature,
        "max_tokens": 1800,
    })
    resp.raise_for_status()
    data = resp.json()
    return data.get("response", ""), data.get("metrics", {})


async def call_big_model(client: httpx.AsyncClient, prompt: str, temperature: float = 0.2) -> tuple[str, dict]:
    """Model besar (eskalasi): lewat Groq API yang kompatibel dengan OpenAI."""
    t0 = time.perf_counter()
    resp = await client.post(GROQ_URL, headers={"Authorization": f"Bearer {groq_key()}"}, json={
        "model": GROQ_MODEL,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                     {"role": "user", "content": prompt}],
        "temperature": temperature,
        "max_tokens": 8000,
    })
    if resp.status_code >= 400:
        raise RuntimeError(f"Groq {resp.status_code}: {resp.text[:300]}")
    data = resp.json()
    usage = data.get("usage", {}) or {}
    secs = time.perf_counter() - t0
    out_tok = usage.get("completion_tokens") or 0
    metrics = {"prompt_tokens": usage.get("prompt_tokens"), "completion_tokens": out_tok,
               "tokens_per_sec": round(out_tok / secs, 1) if secs > 0 and out_tok else None}
    return data["choices"][0]["message"].get("content") or "", metrics


async def agent_stream(req: IntegrateRequest):
    started = time.perf_counter()
    sc = SCENARIOS.get(req.scenario)
    if sc is None:
        yield event("error", message=f"Skenario '{req.scenario}' tidak dikenal. Pilihan: {', '.join(SCENARIOS)}.")
        return
    filename = req.filename or sc["doc"]
    # Tugas utama selalu dari skenario (karena tesnya milik skenario); kolom form hanya instruksi tambahan
    extra = req.task.strip()
    task = sc["default_task"] + (f"\nInstruksi tambahan dari pengguna (ikuti selama tidak melanggar kontrak): {extra}" if extra else "")
    yield event("start", task=task, model=MODEL_NAME, max_attempts=req.max_attempts,
                scenario=req.scenario, scenario_title=sc["title"], client_file=sc["client_file"])

    # 1. RETRIEVE
    try:
        docs = await run_in_threadpool(retrieve_docs, filename, sc["queries"])
    except Exception as e:
        yield event("error", message=f"Gagal mengambil dokumentasi dari Qdrant: {e}")
        return
    if not docs:
        yield event("error", message="Dokumentasi belum di-index. Upload PDF dokumentasi API di halaman Repository / Files dulu.")
        return
    yield event("retrieve", sections=[{"title": section_title(d["text"]), "page": d["page"], "score": d["score"]} for d in docs])
    context = "\n\n".join(f"[Sumber: Hal. {d['page']}]\n{d['text']}" for d in docs)

    code, failures, attempt = None, None, 0
    passed_all = False
    stuck = False
    rules: dict[str, list[dict]] = {}
    # Kode terbaik sejauh ini (mencegah regresi: perbaikan berikutnya selalu berangkat dari kode terbaik)
    escalated = False
    warned_no_key = False
    models_used: list[str] = []
    last_errors: tuple = ()
    repeated = 0
    best = {"score": -1, "passed": 0, "attempt": 0, "code": None, "failures": None, "rules": {}}
    async with httpx.AsyncClient(timeout=180.0) as client:
        for attempt in range(1, req.max_attempts + 1):
            # 2. GENERATE / 4. HEAL
            phase = "generate" if code is None else "heal"
            # Eskalasi: model kecil macet (kode sama / error sama 2x berturut-turut) -> pindah ke model besar
            if not escalated and (stuck or repeated >= 1):
                if groq_key():
                    escalated = True
                    yield event("escalate", attempt=attempt, from_model=MODEL_NAME, to_model=ESCALATION_NAME,
                                reason=("Kode sama persis dengan percobaan sebelumnya." if stuck else
                                        f"Error yang sama muncul {repeated + 1}x berturut-turut."))
                elif not warned_no_key:
                    warned_no_key = True
                    yield event("escalate_unavailable", attempt=attempt,
                                reason="Model kecil macet, tapi GROQ_API_KEY belum diisi di .env, jadi tetap memakai model kecil.")
            current_model = ESCALATION_NAME if escalated else MODEL_NAME
            models_used.append(current_model)
            yield event("thinking", attempt=attempt, phase=phase, model=current_model)
            t0 = time.perf_counter()
            prompt = build_prompt(task, context, code, failures, stuck, rules, 0 if escalated else repeated, sc)
            try:
                if escalated:
                    answer, metrics = await call_big_model(client, prompt, temperature=0.2)
                else:
                    answer, metrics = await call_model(client, prompt,
                                                       temperature=0.5 if (stuck or repeated >= 1) else 0.2)
            except Exception as e:
                yield event("error", message=f"Model {current_model} gagal dipanggil: {e}")
                return
            previous = code
            code = extract_code(answer, sc["key_function"])
            stuck = previous is not None and code.strip() == previous.strip()
            yield event("code", attempt=attempt, phase=phase, code=code, previous_code=previous, model=current_model,
                        duration_ms=round((time.perf_counter() - t0) * 1000), metrics=metrics, unchanged=stuck)

            # Pemeriksaan struktur sebelum test (cepat, tanpa menjalankan kode)
            problems = structure_check(code, sc["required"])
            if problems:
                yield event("structure_fail", attempt=attempt, problems=problems)
                yield event("test_result", attempt=attempt, results=problems, passed=0, total=sc["test_count"], duration_ms=0)
                failures = problems
                if best["code"] is not None:
                    yield event("revert", attempt=attempt, best_attempt=best["attempt"],
                                best_passed=best["passed"], new_passed=0,
                                reason="Kode baru tidak lolos pemeriksaan struktur.")
                    code, failures, rules = best["code"], best["failures"], best["rules"]
                continue

            # 3. TEST
            yield event("testing", attempt=attempt)
            t1 = time.perf_counter()
            results, _stderr = await run_in_threadpool(run_acceptance_tests, code, sc)
            passed = sum(1 for r in results if r["passed"])
            errors_now = error_signature([r for r in results if not r["passed"]])
            repeated = repeated + 1 if (errors_now and errors_now == last_errors) else 0
            last_errors = errors_now
            yield event("test_result", attempt=attempt, results=results, passed=passed, total=len(results),
                        duration_ms=round((time.perf_counter() - t1) * 1000), repeated=repeated)
            if passed == len(results):
                passed_all = True
                break
            failures = [r for r in results if not r["passed"]]
            score = score_results(results)

            # Lebih buruk dari kode terbaik? Buang kode baru, perbaiki lagi dari kode terbaik.
            if score < best["score"]:
                yield event("revert", attempt=attempt, best_attempt=best["attempt"],
                            best_passed=best["passed"], new_passed=passed,
                            reason=(f"Jumlah test lulus sama ({passed}/4), tapi kode ini crash sebelum sampai ke server BND."
                                    if passed == best["passed"] else
                                    f"Test lulus turun dari {best['passed']}/4 menjadi {passed}/4."))
                code, failures, rules = best["code"], best["failures"], best["rules"]
                continue

            # Cari aturan dokumentasi yang relevan dengan setiap error (dipakai di percobaan berikutnya)
            if attempt < req.max_attempts:
                rules = await run_in_threadpool(lookup_rules_for_errors, failures, filename)
                yield event("lookup", attempt=attempt, items=[
                    {"error": q, "sections": [{"title": section_title(r["text"]), "page": r["page"]} for r in hits]}
                    for q, hits in rules.items()
                ])
            # Sama bagus atau lebih bagus -> jadi kode terbaik yang baru
            best = {"score": score, "passed": passed, "attempt": attempt,
                    "code": code, "failures": failures, "rules": rules}

    if passed_all:
        final_code, best_passed, best_attempt = code, sc["test_count"], attempt
    elif best["code"] is not None:
        final_code, best_passed, best_attempt = best["code"], best["passed"], best["attempt"]
    else:
        final_code, best_passed, best_attempt = code, 0, attempt
    yield event("done", client_file=sc["client_file"], total_tests=sc["test_count"], success=passed_all, attempts=attempt, final_code=final_code,
                best_passed=best_passed, best_attempt=best_attempt,
                total_ms=round((time.perf_counter() - started) * 1000),
                model=(f"{MODEL_NAME} → {ESCALATION_NAME}" if escalated else MODEL_NAME),
                attempts_small=models_used.count(MODEL_NAME), attempts_big=models_used.count(ESCALATION_NAME))


@router.get("/status")
async def model_status():
    """Status model yang SUNGGUHAN dicek (dipakai sidebar), bukan label tetap."""
    small_online = False
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            await client.get(f"{H200_URL}/docs")
        small_online = True          # ada jawaban HTTP apa pun = server model hidup
    except Exception:
        small_online = False
    return {"small_model": MODEL_NAME, "small_online": small_online,
            "big_model": ESCALATION_NAME, "big_configured": bool(groq_key())}


@router.get("/scenarios")
async def list_scenarios():
    """
    Satu sumber kebenaran: halaman Agent Run mengambil daftar skenario dari sini.
    doc_indexed = apakah dokumen skenario itu sudah diunggah di Repository / Files (ada di Qdrant).
    """
    try:
        payloads = await run_in_threadpool(rag.scroll_all_payloads)
        indexed = {p.get("filename") for p in payloads}
    except Exception:
        indexed = set()
    return [{"key": key, "title": sc["title"], "task": sc["default_task"], "doc": sc["doc"],
             "client_file": sc["client_file"], "test_count": sc["test_count"],
             "doc_indexed": sc["doc"] in indexed}
            for key, sc in SCENARIOS.items()]


@router.post("/integrate")
async def integrate(req: IntegrateRequest):
    return StreamingResponse(agent_stream(req), media_type="application/x-ndjson")