"""
Mock server Bank Nusantara Digital (BND) Open Banking API v2.3.
Server tiruan yang MEMERIKSA aturan dokumentasi dengan sungguhan:
OAuth2 token, header wajib, tanda tangan HMAC, timestamp +07:00, idempotency, batas nominal.
Dipakai sebagai "ujian" untuk kode yang ditulis agen.
"""
import base64
import hashlib
import hmac
import secrets
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

router = APIRouter()

# Kredensial sandbox (fiktif)
CLIENT_ID = "bnd-demo-client"
CLIENT_SECRET = "bnd-demo-secret-2026"
PARTNER_ID = "PTN00123"
PATH_PREFIX = "/mock/bnd"

_tokens: set[str] = set()
_by_idempotency: dict[str, dict] = {}
_by_reference: dict[str, str] = {}   # partner_reference_no -> idempotency key
_transfers: dict[str, dict] = {}


def bnd_error(http: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=http, content={
        "error_code": code, "message": message, "trace_id": uuid.uuid4().hex[:16],
    })


def reset_state():
    _tokens.clear(); _by_idempotency.clear(); _by_reference.clear(); _transfers.clear()


@router.get("/health")
async def health():
    return {"status": "ok", "bank": "BND (mock)", "partner_id": PARTNER_ID}


@router.post("/oauth2/token")
async def issue_token(request: Request):
    auth = request.headers.get("authorization", "")
    expected = "Basic " + base64.b64encode(f"{CLIENT_ID}:{CLIENT_SECRET}".encode()).decode()
    if auth != expected:
        return bnd_error(401, "BND-401-01", "Kredensial client tidak valid (gunakan Basic base64(client_id:client_secret)).")
    form = await request.form()
    if form.get("grant_type") != "client_credentials":
        return bnd_error(400, "BND-400-03", "grant_type harus client_credentials.")
    token = "bnd_" + secrets.token_urlsafe(24)
    _tokens.add(token)
    return {"access_token": token, "token_type": "Bearer", "expires_in": 900,
            "scope": form.get("scope") or "balance transfer va"}


async def verify_request(request: Request, raw_body: bytes):
    """Cek header wajib + tanda tangan. Mengembalikan JSONResponse kalau gagal, None kalau lolos."""
    auth = request.headers.get("authorization", "")
    if not auth.startswith("Bearer ") or auth[7:] not in _tokens:
        return bnd_error(401, "BND-401-01", "Access token tidak valid atau kedaluwarsa.")
    if request.headers.get("x-partner-id") != PARTNER_ID:
        return bnd_error(400, "BND-400-03", "Header X-Partner-ID wajib dan harus sesuai ID partner.")

    ts = request.headers.get("x-timestamp", "")
    try:
        parsed = datetime.fromisoformat(ts)
    except ValueError:
        return bnd_error(401, "BND-401-02", "Timestamp tidak valid: gunakan ISO-8601, contoh 2026-12-16T09:15:00+07:00.")
    if not ts.endswith("+07:00"):
        return bnd_error(401, "BND-401-02", "Timestamp tidak valid: zona waktu harus +07:00.")
    if abs((datetime.now(timezone.utc) - parsed).total_seconds()) > 300:
        return bnd_error(401, "BND-401-02", "Timestamp tidak valid: selisih dengan waktu server lebih dari 5 menit.")

    path = request.url.path[len(PATH_PREFIX):] if request.url.path.startswith(PATH_PREFIX) else request.url.path
    body_hash = hashlib.sha256(raw_body).hexdigest().lower()
    string_to_sign = f"{request.method.upper()}:{path}:{body_hash}:{ts}"
    expected_sig = base64.b64encode(
        hmac.new(CLIENT_SECRET.encode(), string_to_sign.encode(), hashlib.sha256).digest()
    ).decode()
    if not hmac.compare_digest(request.headers.get("x-signature", ""), expected_sig):
        return bnd_error(401, "BND-401-02", "Signature tidak valid.")
    return None


@router.post("/v2/transfers")
async def create_transfer(request: Request):
    raw = await request.body()
    failure = await verify_request(request, raw)
    if failure:
        return failure

    idem = request.headers.get("idempotency-key")
    if not idem:
        return bnd_error(400, "BND-400-03", "Header Idempotency-Key wajib untuk semua POST.")
    if idem in _by_idempotency:
        return JSONResponse(status_code=202, content=_by_idempotency[idem])

    try:
        import json
        body = json.loads(raw or b"{}")
    except ValueError:
        return bnd_error(400, "BND-400-03", "Body harus JSON valid.")

    ref = body.get("partner_reference_no")
    src, dst, amount = body.get("source_account"), body.get("beneficiary_account"), body.get("amount")
    if not isinstance(ref, str) or not ref or len(ref) > 32 or not ref.isalnum():
        return bnd_error(400, "BND-400-03", "partner_reference_no wajib, alfanumerik, maks. 32 karakter.")
    for name, value in (("source_account", src), ("beneficiary_account", dst)):
        if not isinstance(value, str) or len(value) != 10 or not value.isdigit():
            return bnd_error(400, "BND-400-03", f"{name} wajib berupa string 10 digit.")
    if src == dst:
        return bnd_error(400, "BND-400-03", "beneficiary_account tidak boleh sama dengan source_account.")
    if not isinstance(amount, int) or isinstance(amount, bool):
        return bnd_error(400, "BND-400-03", "amount wajib integer tanpa desimal.")
    if amount < 10_000 or amount > 100_000_000:
        return bnd_error(422, "BND-422-09", "Nominal di luar batas: min Rp 10.000, maks Rp 100.000.000 per transaksi.")
    remark = body.get("remark")
    if remark is not None and (not isinstance(remark, str) or len(remark) > 50):
        return bnd_error(400, "BND-400-03", "remark maks. 50 karakter.")
    if ref in _by_reference:
        return bnd_error(409, "BND-409-06", "partner_reference_no duplikat.")

    transfer_id = f"TRF-{datetime.now().strftime('%Y%m%d')}-{len(_transfers) + 1:06d}"
    result = {"transfer_id": transfer_id, "partner_reference_no": ref, "status": "PENDING",
              "created_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")}
    _by_idempotency[idem] = result
    _by_reference[ref] = idem
    _transfers[transfer_id] = result
    return JSONResponse(status_code=202, content=result)


@router.get("/v2/transfers/{transfer_id}")
async def get_transfer(transfer_id: str, request: Request):
    failure = await verify_request(request, b"")
    if failure:
        return failure
    if transfer_id not in _transfers:
        return bnd_error(404, "BND-404-05", "Transfer tidak ditemukan.")
    return {**_transfers[transfer_id], "status": "SUCCESS"}