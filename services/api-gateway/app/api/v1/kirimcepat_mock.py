"""
Mock server KirimCepat Logistics API v1.4 (fiktif).
Server tiruan yang MEMERIKSA aturan dokumentasi dengan sungguhan:
X-Client-Id + X-Api-Key, X-Request-Time (Unix epoch detik, maks. selisih 300 detik),
tanda tangan HMAC-SHA256 hex huruf kecil atas "client_id|request_time|raw_body",
berat dalam gram kelipatan 100, kode pos string 5 digit, reference unik.
Dipakai sebagai "ujian" kedua untuk kode yang ditulis agen (aturannya sengaja berbeda dari BND).
"""
import hashlib
import hmac
import json
import math
import re
import time
import uuid
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter()

# Kredensial sandbox (fiktif)
CLIENT_ID = "kc-demo-client"
API_KEY = "kc_live_demo_7f3a"
API_SECRET = "kc-secret-2026"
PATH_PREFIX = "/mock/kirimcepat"

PRICE_PER_KG = {"REG": 9000, "EXP": 15000}
WIB = timezone(timedelta(hours=7))

_by_reference: dict[str, str] = {}   # reference -> awb
_shipments: dict[str, dict] = {}
_counter = {"n": 0}


def kc_error(http: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=http, content={"error_code": code, "message": message})


def verify_request(request: Request, raw_body: bytes):
    """Cek header wajib + tanda tangan. Mengembalikan JSONResponse kalau gagal, None kalau lolos."""
    if request.headers.get("x-client-id") != CLIENT_ID or request.headers.get("x-api-key") != API_KEY:
        return kc_error(401, "KC-401-01", "X-Client-Id atau X-Api-Key tidak valid.")
    req_time = request.headers.get("x-request-time", "")
    if not re.fullmatch(r"\d{9,11}", req_time):
        return kc_error(401, "KC-401-02", "X-Request-Time harus Unix epoch dalam DETIK (bilangan bulat), contoh 1765862400.")
    if abs(time.time() - int(req_time)) > 300:
        return kc_error(401, "KC-401-02", "X-Request-Time berbeda lebih dari 300 detik dari waktu server.")
    string_to_sign = f"{CLIENT_ID}|{req_time}|".encode() + raw_body
    expected = hmac.new(API_SECRET.encode(), string_to_sign, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(request.headers.get("x-signature", ""), expected):
        return kc_error(401, "KC-401-03", "X-Signature tidak cocok. Format: hex huruf kecil dari "
                                          "HMAC_SHA256(api_secret, client_id|X-Request-Time|RAW_BODY).")
    return None


def parse_json(raw_body: bytes):
    try:
        data = json.loads(raw_body or b"{}")
        return data if isinstance(data, dict) else None
    except ValueError:
        return None


def check_postal(value) -> bool:
    return isinstance(value, str) and re.fullmatch(r"\d{5}", value) is not None


def check_weight_and_service(data: dict):
    if "weight_kg" in data:
        return kc_error(422, "KC-422-02", "weight_kg tidak lagi diterima sejak v1.4. Gunakan weight_grams (integer).")
    w = data.get("weight_grams")
    if not isinstance(w, int) or isinstance(w, bool):
        return kc_error(422, "KC-422-02", "weight_grams harus integer (satuan gram).")
    if w % 100 != 0:
        return kc_error(422, "KC-422-03", "weight_grams harus kelipatan 100 (bulatkan ke atas).")
    if not 100 <= w <= 50000:
        return kc_error(422, "KC-422-04", "weight_grams di luar batas 100 - 50.000.")
    if data.get("service") not in PRICE_PER_KG:
        return kc_error(422, "KC-422-05", "service tidak dikenal (hanya REG atau EXP).")
    return None


def price_of(weight_grams: int, service: str) -> tuple[int, int]:
    kg = math.ceil(weight_grams / 1000)
    return kg, kg * PRICE_PER_KG[service]


@router.get("/health")
async def health():
    return {"status": "ok", "service": "KirimCepat (mock)", "client_id": CLIENT_ID}


@router.post("/v1/rates")
async def rates(request: Request):
    raw = await request.body()
    if (err := verify_request(request, raw)) is not None:
        return err
    data = parse_json(raw)
    if data is None:
        return kc_error(400, "KC-400-01", "Body harus JSON object.")
    if not check_postal(data.get("origin_postal_code")) or not check_postal(data.get("destination_postal_code")):
        return kc_error(422, "KC-422-01", "Kode pos harus string 5 digit.")
    if (err := check_weight_and_service(data)) is not None:
        return err
    kg, price = price_of(data["weight_grams"], data["service"])
    return {"service": data["service"], "weight_grams": data["weight_grams"], "chargeable_kg": kg,
            "price": price, "currency": "IDR", "etd_days": "1" if data["service"] == "EXP" else "2-3"}


@router.post("/v1/shipments")
async def create_shipment(request: Request):
    raw = await request.body()
    if (err := verify_request(request, raw)) is not None:
        return err
    data = parse_json(raw)
    if data is None:
        return kc_error(400, "KC-400-01", "Body harus JSON object.")
    if (err := check_weight_and_service(data)) is not None:
        return err
    for party in ("sender", "receiver"):
        p = data.get(party)
        if not isinstance(p, dict) or not all(p.get(k) for k in ("name", "phone", "address")) or not check_postal(p.get("postal_code")):
            return kc_error(422, "KC-422-01", f"{party} wajib berisi name, phone, address, dan postal_code (string 5 digit).")
    ref = data.get("reference")
    if not isinstance(ref, str) or not ref:
        return kc_error(422, "KC-422-06", "reference wajib diisi.")
    if ref in _by_reference:
        return kc_error(409, "KC-409-02", "reference sudah pernah dipakai.")
    _counter["n"] += 1
    awb = f"KC{datetime.now(WIB):%y%m%d}{_counter['n']:04d}"
    _, price = price_of(data["weight_grams"], data["service"])
    _by_reference[ref] = awb
    _shipments[awb] = {"awb": awb, "reference": ref, "status": "CREATED", "price": price,
                       "history": [{"time": datetime.now(WIB).isoformat(timespec="seconds"),
                                    "status": "CREATED", "note": "Pengiriman dibuat oleh merchant"}]}
    return JSONResponse(status_code=201, content={"awb": awb, "reference": ref, "status": "CREATED", "price": price})


@router.get("/v1/shipments/{awb}/tracking")
async def tracking(awb: str, request: Request):
    raw = await request.body()
    if (err := verify_request(request, raw)) is not None:
        return err
    s = _shipments.get(awb)
    if not s:
        return kc_error(404, "KC-404-01", "AWB tidak ditemukan.")
    return {"awb": awb, "status": s["status"], "history": s["history"]}