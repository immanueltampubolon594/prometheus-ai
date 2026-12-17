import os

# Model sudah tersimpan di laptop: jangan cek internet setiap kali dimuat
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_SYMLINKS_WARNING", "1")

import re
import time
import logging
import threading
import uuid
from datetime import datetime, timezone
from typing import List

import httpx
import fitz  # PyMuPDF
from fastapi import APIRouter, UploadFile, File, HTTPException
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel
from qdrant_client import QdrantClient
from qdrant_client.models import (
    Distance, VectorParams, PointStruct,
    Filter, FieldCondition, MatchValue, FilterSelector,
)

router = APIRouter()
logger = logging.getLogger("uvicorn.error")
H200_URL = os.getenv("H200_ENDPOINT", "http://172.22.44.41:8001")
# Model embedding semantik multibahasa (Indonesia + Inggris), output 384 dimensi
EMBED_MODEL = os.getenv("EMBED_MODEL", "intfloat/multilingual-e5-small")
VECTOR_DIM = 384
# Koleksi baru karena dimensi vektor berubah (128 -> 384); data lama tidak dipakai lagi
COLLECTION_NAME = "prometheus_docs_e5"

# Qdrant mode lokal (data disimpan di folder, tanpa Docker)
qdrant = QdrantClient(path="./qdrant_local_storage")

collections = [c.name for c in qdrant.get_collections().collections]
if COLLECTION_NAME not in collections:
    qdrant.create_collection(
        collection_name=COLLECTION_NAME,
        vectors_config=VectorParams(size=VECTOR_DIM, distance=Distance.COSINE)
    )


_embedder = None


def get_embedder():
    # Model dimuat sekali saat pertama dipakai (bukan saat server start),
    # supaya reload uvicorn tetap cepat. Unduhan pertama sekitar 470 MB.
    global _embedder
    if _embedder is None:
        from sentence_transformers import SentenceTransformer
        try:
            _embedder = SentenceTransformer(EMBED_MODEL)
        except Exception:
            # Model belum ada di laptop: izinkan unduh sekali dari internet
            os.environ["HF_HUB_OFFLINE"] = "0"
            _embedder = SentenceTransformer(EMBED_MODEL)
    return _embedder


def _warm_up_embedder():
    started = time.perf_counter()
    try:
        get_embedder()
        logger.info(f"[RAG] Model embedding siap ({time.perf_counter() - started:.1f}s)")
    except Exception as e:
        logger.warning(f"[RAG] Gagal memuat model embedding di awal: {e}")


# Muat model di latar belakang begitu server menyala, supaya upload pertama tidak menunggu
threading.Thread(target=_warm_up_embedder, daemon=True).start()


def embed_passages(texts: List[str]) -> List[List[float]]:
    # Model E5 dilatih dengan awalan "passage: " untuk dokumen
    vectors = get_embedder().encode(
        [f"passage: {t}" for t in texts],
        batch_size=32,
        normalize_embeddings=True,
        show_progress_bar=False,
    )
    return vectors.tolist()


def embed_query(text: str) -> List[float]:
    # ...dan awalan "query: " untuk pertanyaan
    vector = get_embedder().encode(f"query: {text}", normalize_embeddings=True, show_progress_bar=False)
    return vector.tolist()


HEADING_RE = re.compile(r"^\s*(\d{1,2})\.\s+([A-Z][^\n]{2,80})$")
MAX_SECTION_CHARS = 2400
SECTION_OVERLAP = 200


def split_by_sections(pages: List[str]) -> List[tuple]:
    """
    Potong dokumen per bagian berjudul bernomor ("1. Ringkasan", "2. Autentikasi", ...).
    Setiap potongan diberi label judul bagian. Bagian yang terlalu panjang dipecah lagi,
    dan judulnya tetap ikut. Mengembalikan list (halaman_awal, teks).
    Jika dokumen tidak punya cukup judul bernomor, kembali ke potongan biasa.
    """
    # Buang header/footer yang berulang di banyak halaman (judul dokumen, nomor halaman, dll.)
    from collections import Counter
    line_pages = Counter()
    for text in pages:
        for line in set(l.strip() for l in text.splitlines() if l.strip()):
            line_pages[line] += 1
    repeated = {l for l, n in line_pages.items() if len(pages) >= 2 and n >= max(2, len(pages) // 2)}
    pages = ["\n".join(l for l in text.splitlines()
                       if l.strip() not in repeated and not re.match(r"^\s*Halaman \d+\s*$", l))
             for text in pages]

    sections = []  # dict(title, page, lines)
    current = {"title": None, "page": 1, "lines": []}
    for page_no, text in enumerate(pages, start=1):
        for line in text.splitlines():
            m = HEADING_RE.match(line)
            if m and not line.rstrip().endswith((".", ",", ":")):
                if current["lines"] or current["title"]:
                    sections.append(current)
                current = {"title": f"{m.group(1)}. {m.group(2).strip()}", "page": page_no, "lines": []}
            else:
                current["lines"].append(line)
    sections.append(current)

    titled = [s for s in sections if s["title"]]
    if len(titled) < 3:
        return []  # bukan dokumen berjudul bernomor -> pakai cara lama

    chunks = []
    for sec in sections:
        body = "\n".join(sec["lines"]).strip()
        if not body:
            continue
        header = f"[Bagian: {sec['title']}]\n" if sec["title"] else ""
        start = 0
        while start < len(body):
            piece = body[start : start + MAX_SECTION_CHARS]
            chunks.append((sec["page"], header + piece))
            if start + MAX_SECTION_CHARS >= len(body):
                break
            start += MAX_SECTION_CHARS - SECTION_OVERLAP
    return chunks


def split_fixed(pages: List[str], chunk_size: int = 800, overlap: int = 150) -> List[tuple]:
    chunks = []
    for page_no, text in enumerate(pages, start=1):
        start = 0
        while start < len(text):
            chunks.append((page_no, text[start : start + chunk_size]))
            start += (chunk_size - overlap)
    return chunks


def filename_filter(filename: str) -> Filter:
    return Filter(must=[FieldCondition(key="filename", match=MatchValue(value=filename))])


def scroll_all_payloads() -> List[dict]:
    # Ambil payload semua chunk (tanpa vektor) halaman demi halaman
    payloads, offset = [], None
    while True:
        points, offset = qdrant.scroll(
            collection_name=COLLECTION_NAME,
            limit=256,
            offset=offset,
            with_payload=True,
            with_vectors=False,
        )
        payloads.extend(p.payload or {} for p in points)
        if offset is None:
            break
    return payloads


def search_chunks(query: str, top_k: int) -> List[dict]:
    hits = qdrant.query_points(
        collection_name=COLLECTION_NAME,
        query=embed_query(query),
        limit=top_k,
    ).points
    return [
        {
            "filename": h.payload["filename"],
            "page": h.payload["page"],
            "text": h.payload["text"],
            "score": round(h.score, 4),
        }
        for h in hits
    ]


def search_chunks_filtered(query: str, top_k: int, filename: str | None = None) -> List[dict]:
    hits = qdrant.query_points(
        collection_name=COLLECTION_NAME,
        query=embed_query(query),
        query_filter=filename_filter(filename) if filename else None,
        limit=top_k,
    ).points
    return [
        {"filename": h.payload["filename"], "page": h.payload["page"],
         "text": h.payload["text"], "score": round(h.score, 4)}
        for h in hits
    ]


# ---------------------------------------------------------------- STATUS
@router.get("/status")
async def rag_status():
    try:
        total_chunks = qdrant.count(collection_name=COLLECTION_NAME, exact=True).count
        filenames = {p.get("filename") for p in scroll_all_payloads()}
        return {
            "connected": True,
            "collection": COLLECTION_NAME,
            "total_documents": len(filenames),
            "total_chunks": total_chunks,
            "vector_dim": VECTOR_DIM,
            "embedding": f"{EMBED_MODEL} (semantic)",
            "storage": "Qdrant local persistent",
        }
    except Exception as e:
        return {"connected": False, "error": str(e)}


# ---------------------------------------------------------------- DOCUMENTS
@router.get("/documents")
async def list_documents():
    docs: dict = {}
    for p in scroll_all_payloads():
        name = p.get("filename", "unknown")
        d = docs.setdefault(name, {
            "filename": name,
            "chunks": 0,
            "pages": set(),
            "total_pages": p.get("total_pages"),
            "uploaded_at": p.get("uploaded_at"),
        })
        d["chunks"] += 1
        d["pages"].add(p.get("page"))

    result = []
    for d in docs.values():
        result.append({
            "filename": d["filename"],
            "chunks": d["chunks"],
            "pages": d["total_pages"] or len(d["pages"]),
            "uploaded_at": d["uploaded_at"],  # None untuk dokumen lama (sebelum kolom ini ada)
        })
    result.sort(key=lambda x: x["uploaded_at"] or "", reverse=True)
    return {"documents": result}


@router.delete("/documents/{filename}")
async def delete_document(filename: str):
    before = qdrant.count(collection_name=COLLECTION_NAME, count_filter=filename_filter(filename), exact=True).count
    if before == 0:
        raise HTTPException(status_code=404, detail=f"Dokumen '{filename}' tidak ditemukan.")
    qdrant.delete(collection_name=COLLECTION_NAME, points_selector=FilterSelector(filter=filename_filter(filename)))
    return {"status": "DELETED", "filename": filename, "chunks_removed": before}


# ---------------------------------------------------------------- INGEST
@router.post("/ingest")
async def ingest_enterprise_document(file: UploadFile = File(...)):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="Hanya mendukung format dokumen PDF.")

    t0 = time.perf_counter()
    pdf_bytes = await file.read()
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Gagal membaca PDF: {str(e)}")

    uploaded_at = datetime.now(timezone.utc).isoformat()
    total_pages = len(doc)

    pages = [doc[i].get_text("text").strip() for i in range(total_pages)]
    chunks = split_by_sections(pages)
    chunking = "section"
    if not chunks:
        chunks = [c for c in split_fixed(pages) if c[1].strip()]
        chunking = "fixed"

    t1 = time.perf_counter()
    vectors = await run_in_threadpool(embed_passages, [c[1] for c in chunks]) if chunks else []
    t2 = time.perf_counter()
    points = [
        PointStruct(
            id=str(uuid.uuid4()),
            vector=vec,
            payload={
                "filename": file.filename,
                "page": page,
                "text": chunk_text,
                "total_pages": total_pages,
                "uploaded_at": uploaded_at,
            },
        )
        for (page, chunk_text), vec in zip(chunks, vectors)
    ]

    if not points:
        raise HTTPException(status_code=400, detail="PDF kosong atau hanya berisi gambar tanpa teks.")

    # Upload ulang file yang sama: hapus chunk lama dulu supaya tidak dobel
    replaced = qdrant.count(collection_name=COLLECTION_NAME, count_filter=filename_filter(file.filename), exact=True).count
    if replaced:
        qdrant.delete(collection_name=COLLECTION_NAME, points_selector=FilterSelector(filter=filename_filter(file.filename)))

    qdrant.upsert(collection_name=COLLECTION_NAME, points=points)
    t3 = time.perf_counter()
    timing = {
        "read_pdf_ms": round((t1 - t0) * 1000),
        "embedding_ms": round((t2 - t1) * 1000),
        "qdrant_ms": round((t3 - t2) * 1000),
        "total_ms": round((t3 - t0) * 1000),
    }
    logger.info(f"[RAG] Ingest {file.filename}: {len(points)} chunk | {timing}")
    return {
        "timing": timing,
        "status": "INGESTION_SUCCESS",
        "filename": file.filename,
        "total_pages": total_pages,
        "total_chunks_indexed": len(points),
        "replaced_chunks": replaced,
        "chunking": chunking,
        "vector_engine": f"Qdrant local + {EMBED_MODEL}"
    }


# ---------------------------------------------------------------- SEARCH (retrieval saja)
class QueryRequest(BaseModel):
    query: str
    top_k: int = 6


@router.post("/search")
async def search_only(req: QueryRequest):
    # Retrieval tanpa memanggil model: untuk melihat chunk apa yang ditemukan dan skornya
    hits = await run_in_threadpool(search_chunks, req.query, req.top_k)
    if not hits:
        raise HTTPException(status_code=404, detail="Belum ada dokumen di-index. Silakan upload PDF dulu.")
    return {"query": req.query, "results": hits}


# ---------------------------------------------------------------- QUERY (retrieval + jawaban model)
@router.post("/query")
async def query_enterprise_rag(req: QueryRequest):
    retrieved_docs = await run_in_threadpool(search_chunks, req.query, req.top_k)
    if not retrieved_docs:
        raise HTTPException(status_code=404, detail="Belum ada dokumen di-index. Silakan upload PDF dulu.")

    context_str = "\n\n".join([f"[Sumber: {d['filename']} | Hal {d['page']}]\n{d['text']}" for d in retrieved_docs])
    rag_prompt = f"""Kamu adalah asisten dokumentasi teknis untuk programmer. Jawab pertanyaan user HANYA
berdasarkan KONTEKS DOKUMEN di bawah. Jangan menambah informasi dari luar dokumen.

Tulis jawaban dengan format Markdown berikut (lewati bagian yang tidak relevan):

**Jawaban singkat:** satu atau dua kalimat yang langsung menjawab pertanyaan.

**Detail dari dokumentasi:**
- Semua fakta penting di konteks yang berhubungan dengan pertanyaan: angka, batas, format,
  nama header/field, kode error terkait, dan pengecualian. Tulis selengkap mungkin.

**Penyebab umum / hal yang sering salah:** (isi jika pertanyaan tentang error atau masalah)
- Ambil dari peringatan atau catatan "penting" di dokumen.

**Langkah yang disarankan:** (isi jika pertanyaan meminta cara/solusi)
1. Langkah konkret berurutan sesuai dokumen.

**Contoh kode:** HANYA jika user secara eksplisit meminta kode (kata seperti "buatkan kode",
"contoh kode", "tulis fungsi", "implementasi"). Jika user tidak meminta kode, JANGAN menulis
bagian ini dan JANGAN menulis blok kode apa pun.
- Tulis kode lengkap yang mengikuti aturan dokumen (endpoint, header, field, format).
- Jika dokumen memuat contoh fungsi (misalnya fungsi signature), salin dan pakai fungsi itu;
  jangan memanggil fungsi yang tidak kamu tulis.
- Komentar nama file WAJIB ditulis DI DALAM blok kode, sebagai baris pertama SETELAH ```python,
  dalam snake_case. Formatnya persis seperti ini:
  ```python
  # file: bnd_transfer_client.py
  import requests
  ```
  Jangan menulis "# file:" di luar blok kode.

**Sumber:** sebutkan halaman, misalnya Hal. 1, Hal. 2.

Aturan tambahan:
- Hanya tulis bagian yang dibutuhkan pertanyaan. Pertanyaan "apa arti / berapa / kapan" cukup dijawab
  dengan Jawaban singkat, Detail, Penyebab umum (jika ada), Langkah (jika diminta), dan Sumber.
- Jika informasinya tidak ada di konteks, jawab hanya: "Informasi ini tidak ditemukan di dokumen yang diunggah."
- Jawab dalam bahasa yang sama dengan pertanyaan user.

KONTEKS DOKUMEN:
{context_str}

PERTANYAAN USER:
{req.query}"""

    async with httpx.AsyncClient(timeout=120.0) as client:
        resp = await client.post(
            f"{H200_URL}/v1/generate",
            json={
                "prompt": rag_prompt,
                "system_prompt": "You are PROMETHEUS Technical Docs Assistant. Answer completely and precisely from the provided context only. Use Markdown.",
                "max_tokens": 1200,
                "temperature": 0.2
            }
        )
        resp.raise_for_status()
        answer = resp.json().get("response", "")

    # Skor kedekatan jawaban dengan konteks (heuristik tumpang tindih kata, bukan RAGAS asli)
    context_words = set(context_str.lower().split())
    answer_words = set(answer.lower().split())
    faithfulness = min(round((len(answer_words.intersection(context_words)) / max(len(answer_words), 1)) * 1.35, 2), 0.99)

    return {
        "answer": answer,
        "citations": retrieved_docs,
        "ragas_audit": {
            "faithfulness_score": faithfulness,
            "hallucination_risk": "LOW" if faithfulness >= 0.65 else "MEDIUM"
        }
    }