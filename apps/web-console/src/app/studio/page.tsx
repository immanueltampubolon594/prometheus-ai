"use client";
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Sidebar } from '@/components/Sidebar';
import {
  FileText, Database, UploadCloud, Trash2, Search, Loader2,
  RefreshCw, AlertTriangle, CheckCircle2, Layers
} from 'lucide-react';

const API_BASE = 'http://localhost:8000';

type RagStatus = {
  connected: boolean;
  total_documents?: number;
  total_chunks?: number;
  vector_dim?: number;
  embedding?: string;
  storage?: string;
  error?: string;
};

type RagDocument = {
  filename: string;
  chunks: number;
  pages: number;
  uploaded_at: string | null;
};

type SearchHit = {
  filename: string;
  page: number;
  text: string;
  score: number;
};

export default function RagExplorerPage() {
  const [status, setStatus] = useState<RagStatus | null>(null);
  const [documents, setDocuments] = useState<RagDocument[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [backendDown, setBackendDown] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [deleting, setDeleting] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [topK, setTopK] = useState(4);
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Ambil status Qdrant + daftar dokumen dari backend
  const refresh = useCallback(async () => {
    setLoadingList(true);
    try {
      const [sRes, dRes] = await Promise.all([
        fetch(`${API_BASE}/api/v1/rag/status`),
        fetch(`${API_BASE}/api/v1/rag/documents`),
      ]);
      setStatus(await sRes.json());
      const dData = await dRes.json();
      setDocuments(dData.documents ?? []);
      setBackendDown(false);
    } catch {
      setBackendDown(true);
      setStatus(null);
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const uploadFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setUploadMsg({ ok: false, text: 'Hanya file PDF yang didukung.' });
      return;
    }
    setUploading(true);
    setUploadMsg(null);
    const formData = new FormData();
    formData.append('file', file);
    try {
      const res = await fetch(`${API_BASE}/api/v1/rag/ingest`, { method: 'POST', body: formData });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.status !== 'INGESTION_SUCCESS') {
        throw new Error(data.detail || `HTTP ${res.status}`);
      }
      const replaced = data.replaced_chunks ? ` (menggantikan ${data.replaced_chunks} chunk lama)` : '';
      setUploadMsg({ ok: true, text: `${data.filename}: ${data.total_pages} halaman, ${data.total_chunks_indexed} chunk di-index${replaced}.` });
      await refresh();
    } catch (err: any) {
      setUploadMsg({ ok: false, text: err?.message === 'Failed to fetch' ? 'Backend (port 8000) tidak bisa dihubungi.' : `Upload gagal: ${err?.message}` });
    } finally {
      setUploading(false);
    }
  };

  const deleteDocument = async (filename: string) => {
    if (!window.confirm(`Hapus "${filename}" dari Qdrant? Semua chunk-nya akan dihapus.`)) return;
    setDeleting(filename);
    try {
      const res = await fetch(`${API_BASE}/api/v1/rag/documents/${encodeURIComponent(filename)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      setHits(null);
      await refresh();
    } catch (err: any) {
      alert(`Gagal menghapus: ${err?.message}`);
    } finally {
      setDeleting(null);
    }
  };

  const runSearch = async () => {
    if (!query.trim()) return;
    setSearching(true);
    setSearchError(null);
    setHits(null);
    try {
      const res = await fetch(`${API_BASE}/api/v1/rag/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: query.trim(), top_k: topK }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
      setHits(data.results ?? []);
    } catch (err: any) {
      setSearchError(err?.message === 'Failed to fetch' ? 'Backend (port 8000) tidak bisa dihubungi.' : err?.message);
    } finally {
      setSearching(false);
    }
  };

  const formatDate = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '—';

  const maxScore = hits && hits.length ? Math.max(...hits.map(h => h.score), 0.0001) : 1;

  return (
    <div className="flex h-screen overflow-hidden bg-[#060913] text-gray-100 font-sans">
      <Sidebar />

      <div className="flex-1 flex flex-col h-screen overflow-hidden relative">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0e1628_1px,transparent_1px),linear-gradient(to_bottom,#0e1628_1px,transparent_1px)] bg-[size:3.5rem_3.5rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_40%,#000_70%,transparent_100%)] pointer-events-none opacity-60" />

        <main className="relative z-10 flex-1 overflow-y-auto px-8 py-8">
          <div className="max-w-6xl mx-auto space-y-6">

            {/* JUDUL */}
            <div className="flex items-end justify-between gap-4">
              <div>
                <h1 className="text-3xl font-bold text-white flex items-center gap-3">
                  <FileText className="text-cyan-400" size={28} /> Enterprise RAG & File Explorer
                </h1>
                <p className="text-sm text-gray-400 mt-1.5">Kelola dokumen yang di-index ke Qdrant dan uji hasil pencarian sebelum dijawab model.</p>
              </div>
              <button
                onClick={refresh}
                disabled={loadingList}
                className="flex items-center gap-1.5 text-xs text-gray-300 bg-[#0d1322] hover:bg-cyan-950/40 border border-cyan-500/30 px-3.5 py-2 rounded-xl transition disabled:opacity-50"
              >
                <RefreshCw size={13} className={`text-cyan-400 ${loadingList ? 'animate-spin' : ''}`} /> Refresh
              </button>
            </div>

            {/* STATUS */}
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="md:col-span-2 bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl p-5">
                <div className="flex items-center gap-2 mb-2">
                  <Database size={18} className={status?.connected ? 'text-cyan-400' : 'text-rose-400'} />
                  <span className={`font-semibold ${status?.connected ? 'text-cyan-300' : 'text-rose-300'}`}>
                    {backendDown ? 'Backend tidak terhubung' : status?.connected ? 'Qdrant terhubung' : loadingList ? 'Memeriksa...' : 'Qdrant bermasalah'}
                  </span>
                </div>
                <p className="text-xs text-gray-400 leading-relaxed">
                  {backendDown
                    ? 'Jalankan uvicorn di services/api-gateway (port 8000), lalu klik Refresh.'
                    : status?.connected
                      ? `${status.storage} • vektor ${status.vector_dim} dimensi • ${status.embedding}`
                      : status?.error ?? '—'}
                </p>
              </div>
              <div className="bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl p-5">
                <div className="text-xs text-gray-400 mb-1">Dokumen</div>
                <div className="text-3xl font-bold text-white">{status?.total_documents ?? '—'}</div>
              </div>
              <div className="bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl p-5">
                <div className="text-xs text-gray-400 mb-1">Total chunk</div>
                <div className="text-3xl font-bold text-white">{status?.total_chunks ?? '—'}</div>
              </div>
            </div>

            {/* UPLOAD + DAFTAR DOKUMEN */}
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_2fr] gap-4">
              <div
                onClick={() => !uploading && fileInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f && !uploading) uploadFile(f);
                }}
                className={`cursor-pointer rounded-2xl border-2 border-dashed p-6 flex flex-col items-center justify-center text-center transition min-h-[220px] ${
                  dragOver ? 'border-cyan-300 bg-cyan-950/40' : 'border-cyan-500/30 bg-[#0d1322]/60 hover:border-cyan-400/60'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadFile(f);
                    e.target.value = '';
                  }}
                />
                {uploading ? (
                  <>
                    <Loader2 size={30} className="text-cyan-400 animate-spin mb-3" />
                    <div className="text-sm text-cyan-200">Membaca PDF dan mengindeks ke Qdrant...</div>
                  </>
                ) : (
                  <>
                    <UploadCloud size={32} className="text-cyan-400 mb-3" />
                    <div className="text-sm font-semibold text-gray-100">Seret PDF ke sini atau klik untuk memilih</div>
                    <div className="text-xs text-gray-500 mt-1">Upload ulang file bernama sama akan menggantikan versi lama</div>
                  </>
                )}
                {uploadMsg && (
                  <div className={`mt-4 text-xs flex items-start gap-1.5 text-left ${uploadMsg.ok ? 'text-emerald-300' : 'text-rose-300'}`}>
                    {uploadMsg.ok ? <CheckCircle2 size={14} className="shrink-0 mt-0.5" /> : <AlertTriangle size={14} className="shrink-0 mt-0.5" />}
                    <span>{uploadMsg.text}</span>
                  </div>
                )}
              </div>

              <div className="bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-cyan-500/20 text-xs font-bold uppercase tracking-wider text-gray-400">
                  Dokumen ter-index
                </div>
                {loadingList ? (
                  <div className="p-6 text-sm text-gray-400 flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> Memuat...</div>
                ) : documents.length === 0 ? (
                  <div className="p-6 text-sm text-gray-500">Belum ada dokumen. Upload PDF pertama di panel kiri.</div>
                ) : (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-left text-[11px] uppercase tracking-wider text-gray-500 border-b border-white/5">
                        <th className="px-5 py-2.5 font-medium">Nama file</th>
                        <th className="px-3 py-2.5 font-medium text-right">Hal.</th>
                        <th className="px-3 py-2.5 font-medium text-right">Chunk</th>
                        <th className="px-3 py-2.5 font-medium">Diunggah</th>
                        <th className="px-5 py-2.5" />
                      </tr>
                    </thead>
                    <tbody>
                      {documents.map((d) => (
                        <tr key={d.filename} className="border-b border-white/5 last:border-0 hover:bg-white/[0.02]">
                          <td className="px-5 py-3">
                            <div className="flex items-center gap-2 min-w-0">
                              <FileText size={15} className="text-cyan-400 shrink-0" />
                              <span className="truncate max-w-[260px]" title={d.filename}>{d.filename}</span>
                            </div>
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-gray-300">{d.pages}</td>
                          <td className="px-3 py-3 text-right font-mono text-gray-300">{d.chunks}</td>
                          <td className="px-3 py-3 text-xs text-gray-400 whitespace-nowrap">{formatDate(d.uploaded_at)}</td>
                          <td className="px-5 py-3 text-right">
                            <button
                              onClick={() => deleteDocument(d.filename)}
                              disabled={deleting === d.filename}
                              title="Hapus dari Qdrant"
                              className="p-1.5 rounded-lg text-gray-500 hover:text-rose-300 hover:bg-rose-500/10 transition disabled:opacity-50"
                            >
                              {deleting === d.filename ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>

            {/* RETRIEVAL TESTER */}
            <div className="bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl p-5">
              <div className="flex items-center gap-2 mb-1">
                <Layers size={17} className="text-cyan-400" />
                <span className="font-semibold text-white">Retrieval Tester</span>
              </div>
              <p className="text-xs text-gray-400 mb-4">Lihat potongan teks yang ditemukan Qdrant untuk sebuah pertanyaan, tanpa memanggil model. Berguna untuk mengecek kualitas pencarian.</p>

              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') runSearch(); }}
                  placeholder="Contoh: Berapa anomali biaya GPU bulan November?"
                  className="flex-1 bg-[#060913] border border-cyan-500/30 focus:border-cyan-400 rounded-xl px-4 py-2.5 text-sm text-gray-100 placeholder-gray-600 focus:outline-none"
                />
                <select
                  value={topK}
                  onChange={(e) => setTopK(Number(e.target.value))}
                  className="bg-[#060913] border border-cyan-500/30 rounded-xl px-3 py-2.5 text-sm text-gray-200 focus:outline-none"
                >
                  {[3, 4, 6, 8].map(k => <option key={k} value={k}>Top {k}</option>)}
                </select>
                <button
                  onClick={runSearch}
                  disabled={searching || !query.trim()}
                  className="flex items-center justify-center gap-1.5 bg-gradient-to-r from-cyan-500 to-teal-400 text-gray-950 font-bold px-5 py-2.5 rounded-xl text-sm disabled:opacity-40 disabled:cursor-not-allowed transition"
                >
                  {searching ? <Loader2 size={15} className="animate-spin" /> : <Search size={15} />} Cari
                </button>
              </div>

              {searchError && <div className="mt-4 text-sm text-rose-300 flex items-center gap-1.5"><AlertTriangle size={14} /> {searchError}</div>}

              {hits && (
                <div className="mt-5 space-y-3">
                  {hits.map((h, i) => (
                    <div key={i} className="bg-[#060913] border border-white/10 rounded-xl p-4">
                      <div className="flex items-center justify-between gap-3 mb-2">
                        <span className="text-xs text-cyan-300 truncate">#{i + 1} · 📄 {h.filename} · Hal. {h.page}</span>
                        <span className="text-xs font-mono text-gray-300 shrink-0">skor {h.score.toFixed(4)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-white/5 mb-3 overflow-hidden">
                        <div className="h-full bg-gradient-to-r from-cyan-500 to-teal-300" style={{ width: `${(h.score / maxScore) * 100}%` }} />
                      </div>
                      <p className="text-xs text-gray-300 leading-relaxed whitespace-pre-wrap line-clamp-6">{h.text}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        </main>
      </div>
    </div>
  );
}