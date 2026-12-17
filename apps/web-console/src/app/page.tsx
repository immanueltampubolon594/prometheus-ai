"use client";
import React, { useState, useRef, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Sidebar } from '@/components/Sidebar';
import { MarkdownMessage } from '@/components/MarkdownMessage';
import { useWorkspace } from '@/context/WorkspaceContext';
import {
  getThread, saveThread, newThreadId, makeTitle,
  getActiveThreadId, setActiveThreadId, onActiveThreadChange,
} from '@/lib/chatHistory';
import {
  ChevronDown, Search, Plus, Sparkles, Paperclip,
  ArrowUp, Loader2, Terminal, Rocket, FileText
} from 'lucide-react';

type Engine = 'auto' | 'coder' | 'swarm' | 'rag';
const API_BASE = 'http://localhost:8000';

// ===================== PENAMAAN FILE OTOMATIS =====================
type CodeBlock = { lang: string; code: string };

// Permintaan yang meminta kode -> lewat jalur Verified Code (kode diuji dulu sebelum ditampilkan)
const CODE_REQUEST = /\b(buat(kan)?|bikin(kan)?|tulis(kan)?|implementasi(kan)?|perbaiki|write|create|implement|generate|fix)\b[\s\S]*\b(fungsi|function|kode|code|script|skrip|program|class|kelas|algoritma|regex|validasi|parser|helper)\b/i;

// Ambil SEMUA blok kode ```bahasa ... ``` dari jawaban Markdown model
const extractCodeBlocks = (text: string): CodeBlock[] => {
  const re = /```([\w+#-]*)[^\n]*\n([\s\S]*?)```/g;
  const blocks: CodeBlock[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text || '')) !== null) {
    const code = match[2].trim();
    if (code) blocks.push({ lang: (match[1] || '').toLowerCase(), code });
  }
  return blocks;
};

// Jaring pengaman: rapikan Markdown dari model sebelum ditampilkan
// - "# file: x.py" yang tertulis DI LUAR blok kode dipindah ke dalam blok kode
// - blok kode yang tidak ditutup akan ditutup
// - blok kode kosong dibuang
const normalizeMarkdown = (text: string): string => {
  if (!text) return text;
  const lines = text.split('\n');
  const out: string[] = [];
  let inFence = false;
  let openerIndex = -1;     // posisi pembuka blok yang sedang terbuka di "out"
  let openerIsBare = false; // pembuka tanpa label bahasa (``` saja)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!inFence && /^\s*(?:#|\/\/|--)\s*file:\s*\S+/i.test(line)) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === '') j++;
      if (j < lines.length && /^\s*```[\w+#-]*\s*$/.test(lines[j])) {
        // Kasus: "# file: x.py" lalu ```python -> tukar urutannya
        openerIndex = out.length;
        openerIsBare = false;
        out.push(lines[j].trim(), line.trim());
        inFence = true;
        i = j;
        continue;
      }
      // Kasus: "# file: x.py" lalu kode tanpa pembuka ``` -> buka blok kode sendiri
      const lang = /\.py\b/i.test(line) ? 'python' : /\.sql\b/i.test(line) ? 'sql'
        : /\.tsx?\b/i.test(line) ? 'typescript' : /\.jsx?\b/i.test(line) ? 'javascript'
        : /\.sh\b/i.test(line) ? 'bash' : '';
      openerIndex = out.length;
      openerIsBare = false;
      out.push('```' + lang, line.trim());
      inFence = true;
      continue;
    }
    if (/^\s*```/.test(line)) {
      if (!inFence) {
        // Pembuka blok yang langsung diikuti penutup (blok kosong) -> buang keduanya
        let j = i + 1;
        while (j < lines.length && lines[j].trim() === '') j++;
        if (j < lines.length && /^\s*```\s*$/.test(lines[j])) { i = j; continue; }
        // Pembuka di baris terakhir tanpa isi -> buang
        if (j >= lines.length) continue;
        openerIndex = out.length;
        openerIsBare = /^\s*```\s*$/.test(line);
      }
      inFence = !inFence;
    }
    out.push(line);
  }
  if (inFence) {
    // ``` tanpa bahasa yang tidak pernah ditutup = sisa tanda yang nyasar -> buang
    if (openerIsBare && openerIndex >= 0) out.splice(openerIndex, 1);
    else out.push('```');
  }
  return out.join('\n').trim();
};

// Poin 4: ekstensi sesuai label bahasa blok kode
const EXTENSIONS: Record<string, string> = {
  python: 'py', py: 'py', sql: 'sql', typescript: 'ts', ts: 'ts', tsx: 'tsx',
  javascript: 'js', js: 'js', jsx: 'jsx', bash: 'sh', sh: 'sh', shell: 'sh',
  json: 'json', yaml: 'yml', yml: 'yml', go: 'go', java: 'java', html: 'html', css: 'css',
};

// Kata umum yang tidak cocok jadi nama file (poin 3)
const STOPWORDS = new Set([
  'buatkan', 'buat', 'bikin', 'tuliskan', 'tulis', 'tolong', 'kode', 'code', 'program', 'script', 'fungsi', 'function',
  'python', 'sql', 'typescript', 'javascript', 'untuk', 'yang', 'dan', 'atau', 'dengan', 'dari', 'pada', 'sesuai',
  'dokumentasi', 'lengkap', 'melakukan', 'contoh', 'sebuah', 'cara', 'bagaimana', 'apa', 'ini', 'itu', 'saya', 'aku',
  'kamu', 'agar', 'bisa', 'please', 'create', 'write', 'make', 'the', 'for', 'and', 'with', 'using', 'how',
]);

const toSnakeCase = (s: string) =>
  s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').toLowerCase();

// Tentukan nama file untuk satu blok kode, dengan urutan prioritas 1 -> 2 -> 3
const suggestFileName = (block: CodeBlock, question: string): { name: string; code: string } => {
  const ext = EXTENSIONS[block.lang] ?? 'txt';
  const lines = block.code.split('\n');

  // Poin 1: baris pertama "# file: nama.py" (atau "// file:" / "-- file:") dari model
  const fileComment = /^\s*(?:#|\/\/|--)\s*file:\s*([\w.\-\/]+)\s*$/i.exec(lines[0] ?? '');
  if (fileComment) {
    const base = fileComment[1].split('/').pop() as string;
    const code = lines.slice(1).join('\n').replace(/^\n+/, '');
    return { name: base.includes('.') ? base : `${base}.${ext}`, code };
  }

  // Poin 2: nama fungsi / class pertama di dalam kode
  const definition =
    /^\s*(?:export\s+)?(?:async\s+)?(?:def|class|function|func)\s+([A-Za-z_]\w*)/m.exec(block.code) ||
    /^\s*(?:export\s+)?(?:const|let)\s+([A-Za-z_]\w*)\s*=\s*(?:async\s*)?\(/m.exec(block.code);
  if (definition) return { name: `${toSnakeCase(definition[1])}.${ext}`, code: block.code };

  // Poin 3: 2-3 kata kunci dari pertanyaan user
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w))
    .slice(0, 3);
  return { name: `${words.length ? words.join('_') : 'snippet'}.${ext}`, code: block.code };
};

// Poin 5: jangan menimpa file yang sudah ada -> transfer.py, transfer_2.py, transfer_3.py ...
const uniqueFileName = (name: string, taken: Set<string>) => {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let i = 2;
  while (taken.has(`${base}_${i}${ext}`)) i++;
  return `${base}_${i}${ext}`;
};
// ==================================================================

export default function PrometheusDevCommandCenter() {
  const router = useRouter();
  const { files, addFiles, setActiveFile } = useWorkspace();

  const [selectedEngine, setSelectedEngine] = useState<Engine>('auto');
  const [citationEnabled, setCitationEnabled] = useState(true);
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [messages, setMessages] = useState<any[]>([]);
  const [attachedFile, setAttachedFile] = useState<string | null>(null);
  
  const fileInputRef = useRef<HTMLInputElement>(null);

  // ===== RIWAYAT PERCAKAPAN =====
  const [threadId, setThreadId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false); // true setelah riwayat dimuat dari browser
  const threadIdRef = useRef<string | null>(null);
  threadIdRef.current = threadId;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const busy = loading || uploading;
  const canSend = prompt.trim().length > 0 && !busy;
  const isChatting = messages.length > 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [prompt]);

  useEffect(() => {
    const link = document.createElement('link');
    link.href = 'https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,600;1,600&family=Plus+Jakarta+Sans:wght@300;400;500;600;700&display=swap';
    link.rel = 'stylesheet';
    document.head.appendChild(link);
  }, []);

  // Buka satu percakapan dari riwayat (atau kosongkan kalau id = null)
  const openThread = (id: string | null) => {
    const thread = id ? getThread(id) : undefined;
    if (thread) {
      setThreadId(thread.id);
      setMessages(thread.messages ?? []);
      setAttachedFile(thread.attachedFile ?? null);
      setSelectedEngine((thread.selectedEngine as Engine) ?? 'auto');
    } else {
      setThreadId(null);
      setMessages([]);
      setAttachedFile(null);
      setSelectedEngine('auto');
    }
    setPrompt('');
  };

  // Saat halaman dibuka / di-refresh: lanjutkan percakapan terakhir
  useEffect(() => {
    openThread(getActiveThreadId());
    setHydrated(true);
    // Saat user memilih riwayat lain di sidebar
    return onActiveThreadChange(() => {
      const id = getActiveThreadId();
      if (id !== threadIdRef.current) openThread(id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Simpan otomatis setiap kali percakapan berubah
  useEffect(() => {
    if (!hydrated || messages.length === 0) return;
    let id = threadIdRef.current;
    const existing = id ? getThread(id) : undefined;
    // Hanya membuka riwayat (tidak ada perubahan) -> jangan simpan ulang
    if (
      existing &&
      existing.attachedFile === attachedFile &&
      existing.selectedEngine === selectedEngine &&
      JSON.stringify(existing.messages) === JSON.stringify(messages)
    ) return;
    if (!id) {
      id = newThreadId();
      setThreadId(id);
      threadIdRef.current = id;
    }
    const firstQuestion = messages.find(m => m.role === 'user')?.content ?? '';
    saveThread({
      id,
      title: existing?.title ?? makeTitle(firstQuestion),
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
      messages,
      attachedFile,
      selectedEngine,
    });
    if (getActiveThreadId() !== id) setActiveThreadId(id);
  }, [messages, attachedFile, selectedEngine, hydrated]);

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;

    setUploading(true);
    const formData = new FormData();
    formData.append('file', file);

    try {
      const res = await fetch(`${API_BASE}/api/v1/rag/ingest`, { method: 'POST', body: formData });
      const data = await res.json().catch(() => ({}));

      if (!res.ok || data.status !== 'INGESTION_SUCCESS') {
        const reason = data.detail || data.message || data.error || `HTTP ${res.status}`;
        alert(`Upload gagal: ${typeof reason === 'string' ? reason : JSON.stringify(reason)}`);
        return;
      }

      setAttachedFile(file.name);
      setSelectedEngine('rag');
      setCitationEnabled(true);
    } catch {
      alert('Pastikan Backend FastAPI (port 8000) dan Qdrant menyala!');
    } finally {
      setUploading(false);
      input.value = '';
    }
  };

  // engineOverride dipakai kalau mode harus langsung berlaku (setState belum sempat update)
  const handleSend = async (customPrompt?: string, engineOverride?: Engine) => {
    const textToSend = (customPrompt ?? prompt).trim();
    if (!textToSend || busy) return;

    const engine = engineOverride ?? selectedEngine;
    setPrompt('');
    setMessages(prev => [...prev, { role: 'user', content: textToSend }]);
    setLoading(true);

    try {
      // 1. MODE SWARM: agen otonom menulis + menjalankan kode di sandbox
      if (engine === 'swarm') {
        const res = await fetch(`${API_BASE}/api/v1/swarm/execute-autonomous`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task: textToSend, max_retries: 3 })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
        setMessages(prev => [...prev, {
          role: 'assistant',
          type: 'swarm',
          content: `Diselesaikan secara otonom dalam ${data.iterations_needed} iterasi.\n\n**Output sandbox:**\n\n\`\`\`text\n${data.execution_output ?? '-'}\n\`\`\``,
          question: textToSend,
          codeBlocks: data.final_code ? [{ lang: 'python', code: data.final_code }] : [],
        }]);
        return;
      }

      // Jawab dari dokumen yang sudah di-ingest ke Qdrant, lengkap dengan sumber halamannya
      const answerFromDocs = async () => {
        const res = await fetch(`${API_BASE}/api/v1/rag/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: textToSend, top_k: 6 })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`);
        const ragAnswer = normalizeMarkdown(data.answer ?? '');
        setMessages(prev => [...prev, {
          role: 'assistant',
          type: 'rag',
          content: ragAnswer,
          citations: citationEnabled ? data.citations : [],
          question: textToSend,
          codeBlocks: extractCodeBlocks(ragAnswer),
        }]);
      };

      // 2. MODE RAG: PDF dilampirkan / mode dokumen dipilih
      if (engine === 'rag' || attachedFile) {
        await answerFromDocs();
        return;
      }

      // 2b. RAG OTOMATIS: pertanyaan jelas soal dokumen yang sudah diunggah di Repository / Files
      //     (pengguna tidak perlu menekan Attach dulu)
      if (engine === 'auto') {
        try {
          const rres = await fetch(`${API_BASE}/api/v1/rag/route`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ query: textToSend, top_k: 3 })
          });
          const route = await rres.json();
          if (rres.ok && route.use_docs) {
            await answerFromDocs();
            return;
          }
        } catch {
          // pengecekan dokumen gagal -> lanjut ke jalur biasa
        }
      }

      // 3. VERIFIED CODE: permintaan kode diuji dulu di sandbox (proses pengujian tidak ditampilkan)
      if ((engine === 'auto' || engine === 'coder') && CODE_REQUEST.test(textToSend)) {
        try {
          const vres = await fetch(`${API_BASE}/api/v1/verify/code`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ question: textToSend })
          });
          const v = await vres.json();
          if (vres.ok && (v.status === 'verified' || v.status === 'partial')) {
            const content = normalizeMarkdown(`${v.explanation || 'Berikut kodenya:'}\n\n\`\`\`python\n${v.code}\n\`\`\``);
            setMessages(prev => [...prev, {
              role: 'assistant',
              type: 'chat',
              content,
              question: textToSend,
              // File untuk Workspace berisi kode + tesnya, jadi Run Code ikut menjalankan tes
              codeBlocks: [{ lang: 'python', code: v.runnable }],
              verification: { status: v.status, passed: v.passed, total: v.total, tests: v.tests },
            }]);
            return;
          }
          // status 'not_verifiable' (bukan kode Python yang bisa diuji) -> lanjut ke chat biasa
        } catch {
          // jalur verifikasi gagal -> lanjut ke chat biasa
        }
      }

      // 4. MODE CHAT / CODER: model H200 menjawab bebas (system prompt diatur di backend)
      const res = await fetch(`${API_BASE}/api/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: textToSend,
          agent_mode: engine === 'coder' ? 'coder' : 'auto',
          temperature: 0.3
        })
      });
      const data = await res.json();
      // 403 = diblokir guardrail, tetap ditampilkan sebagai jawaban
      if (!res.ok && res.status !== 403) throw new Error(data.detail || `HTTP ${res.status}`);

      const answer = res.status === 403 ? `🛡️ ${data.detail}` : normalizeMarkdown(data.response ?? '');
      setMessages(prev => [...prev, {
        role: 'assistant',
        type: 'chat',
        content: answer || '_Model tidak mengembalikan jawaban._',
        question: textToSend,
        codeBlocks: res.status === 403 ? [] : extractCodeBlocks(answer),
        metrics: data.metrics
      }]);
    } catch (err: any) {
      // Tampilkan error yang sebenarnya, BUKAN jawaban palsu
      const reason = err?.message && err.message !== 'Failed to fetch'
        ? `Backend mengembalikan error: ${typeof err.message === 'string' ? err.message : JSON.stringify(err.message)}`
        : 'Gagal terhubung ke Backend API Gateway (localhost:8000). Pastikan uvicorn menyala.';
      setMessages(prev => [...prev, { role: 'assistant', type: 'error', content: `❌ ${reason}` }]);
    } finally {
      setLoading(false);
    }
  };

  // Kirim semua blok kode ke Code Workspace dengan nama file otomatis
  const launchToWorkspace = (blocks: CodeBlock[], question: string) => {
    const taken = new Set(Object.keys(files ?? {}));
    const newFiles: Record<string, string> = {};
    let firstFile = '';
    for (const block of blocks) {
      const { name, code } = suggestFileName(block, question);
      const finalName = uniqueFileName(name, taken);
      taken.add(finalName);
      newFiles[finalName] = code;
      if (!firstFile) firstFile = finalName;
    }
    addFiles(newFiles);
    if (firstFile) setActiveFile(firstFile);
    router.push('/code');
  };

  // New Task: mulai percakapan baru (riwayat lama tetap tersimpan di sidebar)
  const resetThread = () => {
    openThread(null);
    setActiveThreadId(null);
  };

  const AiAvatar = () => (
    <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-cyan-500 via-teal-500 to-emerald-400 p-[1px] shadow-[0_0_15px_rgba(20,184,166,0.4)] shrink-0 mt-1">
      <div className="w-full h-full bg-[#080c14] rounded-[11px] flex items-center justify-center">
        <Terminal size={14} className="text-cyan-400" />
      </div>
    </div>
  );

  const inputBox = (
    <div className="w-full bg-[#0d1322]/95 backdrop-blur-xl border border-cyan-500/40 rounded-2xl p-4 shadow-[0_0_30px_rgba(6,182,212,0.15)] focus-within:border-cyan-400 focus-within:shadow-[0_0_35px_rgba(6,182,212,0.3)] transition-all duration-300">
      {uploading && (
        <div className="mb-3 flex items-center space-x-2 bg-cyan-950/60 border border-cyan-500/45 text-cyan-200 px-3 py-2 rounded-xl text-xs font-medium w-fit animate-pulse">
          <Loader2 size={14} className="animate-spin text-cyan-400 shrink-0" />
          <span>Mengindeks Dokumentasi Teknis ke Qdrant Vector DB...</span>
        </div>
      )}

      {attachedFile && (
        <div className="mb-3 inline-flex items-center gap-2 bg-cyan-950/60 border border-cyan-500/45 text-cyan-200 pl-3 pr-2 py-1.5 rounded-xl text-xs font-medium max-w-full">
          <FileText size={14} className="text-cyan-400 shrink-0" />
          <span className="truncate">{attachedFile}</span>
          <button
            type="button"
            onClick={() => { setAttachedFile(null); setSelectedEngine('auto'); }}
            className="text-cyan-400 hover:text-white px-1.5 py-0.5 rounded-lg hover:bg-cyan-900/50 transition"
          >
            ✕
          </button>
        </div>
      )}

      <div className="flex items-start gap-3 mb-3">
        <textarea
          ref={textareaRef}
          rows={2}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (canSend) handleSend();
            }
          }}
          placeholder={attachedFile ? "Tanyakan apapun mengenai dokumentasi teknis yang terlampir..." : "Tulis instruksi koding, rancang arsitektur, atau lampirkan API Docs (PDF)..."}
          className="w-full resize-none text-[15px] leading-6 text-gray-100 placeholder-gray-500 focus:outline-none bg-transparent"
        />
      </div>

      <div className="flex items-center justify-between mt-3 pt-3 border-t border-cyan-500/20">
        <div className="flex items-center gap-2">
          <input type="file" accept=".pdf,application/pdf" ref={fileInputRef} onChange={handleFileAttach} className="hidden" />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={busy}
            className="flex items-center gap-1.5 text-gray-300 hover:text-white bg-cyan-950/30 hover:bg-cyan-900/50 disabled:opacity-50 text-xs font-medium px-3 py-1.5 rounded-xl border border-cyan-500/30 transition cursor-pointer"
          >
            {uploading ? <Loader2 size={14} className="animate-spin" /> : <Paperclip size={14} className="text-cyan-400" />}
            <span>Attach API Docs (PDF)</span>
          </button>
          
          <button
            type="button"
            onClick={() => setSelectedEngine(selectedEngine === 'swarm' ? 'auto' : 'swarm')}
            className={`flex items-center gap-1.5 text-xs font-medium px-3 py-1.5 rounded-xl border transition cursor-pointer ${
              selectedEngine === 'swarm'
                ? 'bg-cyan-950/60 text-cyan-300 border-cyan-400 shadow-[0_0_15px_rgba(6,182,212,0.3)]'
                : 'text-gray-300 hover:text-white bg-cyan-950/30 border-cyan-500/30 hover:bg-cyan-900/50'
            }`}
          >
            <span>{selectedEngine === 'swarm' ? '⚡ Swarm Mode: ON' : 'Agent Swarm'}</span>
            <ChevronDown size={13} />
          </button>
        </div>

        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => setCitationEnabled(!citationEnabled)}
            className="flex items-center gap-2 cursor-pointer"
          >
            <span className={`w-8 h-[18px] flex items-center rounded-full p-0.5 transition ${citationEnabled ? 'bg-cyan-400 shadow-[0_0_10px_rgba(6,182,212,0.6)]' : 'bg-gray-700'}`}>
              <span className={`bg-white w-3.5 h-3.5 rounded-full shadow transform transition ${citationEnabled ? 'translate-x-3.5' : ''}`} />
            </span>
            <span className="text-xs font-medium text-gray-400">Citations</span>
          </button>

          <button
            type="button"
            onClick={() => handleSend()}
            disabled={!canSend}
            className="w-9 h-9 rounded-xl bg-gradient-to-r from-cyan-500 to-teal-400 hover:opacity-90 disabled:opacity-30 disabled:cursor-not-allowed text-white flex items-center justify-center shadow-[0_0_20px_rgba(6,182,212,0.5)] transition cursor-pointer"
          >
            {loading ? <Loader2 size={16} className="animate-spin text-gray-950" /> : <ArrowUp size={18} className="text-gray-950 font-bold" />}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-[#060913] text-gray-100" style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}>
      <Sidebar />

      {/* BACKGROUND MATRIX GRID EFFECT */}
      <div className="flex-1 flex flex-col h-screen min-w-0 bg-[#060913] relative overflow-hidden">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0e1628_1px,transparent_1px),linear-gradient(to_bottom,#0e1628_1px,transparent_1px)] bg-[size:3.5rem_3.5rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_40%,#000_70%,transparent_100%)] pointer-events-none opacity-60" />

        {/* TOP HEADER */}
        <header className="px-6 py-3.5 flex items-center justify-between border-b border-cyan-500/20 bg-[#080c14]/90 backdrop-blur-md shrink-0 z-10">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#0d1322] border border-cyan-500/40 flex items-center justify-center shadow-[0_0_10px_rgba(6,182,212,0.3)] shrink-0">
              <Terminal size={15} className="text-cyan-400" />
            </div>
            <span className="text-xs sm:text-sm font-bold tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-cyan-300 to-teal-300 truncate">
              PROMETHEUS <span className="font-light text-gray-400">| Developer Copilot</span>
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            
            <button onClick={resetThread} className="flex items-center gap-1.5 bg-gradient-to-r from-cyan-500 to-teal-400 hover:opacity-90 text-gray-950 font-bold px-4 py-1.5 rounded-xl text-sm shadow-[0_0_20px_rgba(6,182,212,0.4)] transition cursor-pointer">
              <Plus size={15} />
              <span>New Task</span>
            </button>
          </div>
        </header>

        {!isChatting ? (
          /* HOME SCREEN (WELCOME) */
          <main className="flex-1 overflow-y-auto flex items-center justify-center px-6 py-12 relative z-10">
            <div className="max-w-3xl w-full flex flex-col items-center text-center pt-2">
              
              {/* HEXAGON TERMINAL ICON */}
              <div className="relative w-16 h-16 mb-6 flex items-center justify-center">
                <div className="absolute inset-0 bg-cyan-500/20 blur-xl rounded-full animate-pulse" />
                <div className="relative w-full h-full bg-[#0d1322] border border-cyan-400/60 rounded-2xl flex items-center justify-center shadow-[0_0_25px_rgba(6,182,212,0.4)] rotate-45">
                  <Terminal size={24} className="text-cyan-300 -rotate-45" />
                </div>
              </div>

              {/* JUDUL UTAMA */}
              <h1 
                className="text-4xl md:text-6xl tracking-tight mb-4 text-white drop-shadow-md"
                style={{ fontFamily: "'Playfair Display', serif" }}
              >
                Autonomous Software{' '}
                <span className="font-semibold italic text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 via-teal-300 to-emerald-400 drop-shadow-[0_0_30px_rgba(6,182,212,0.6)]">
                  Engineer
                </span>
              </h1>
              
              <p className="text-gray-400 text-sm md:text-base max-w-xl mb-8 font-light tracking-wide leading-relaxed">
                Tanyakan soal kode, minta dibuatkan fungsi, atau unggah dokumentasi API. Kode yang diminta diuji dulu sebelum diberikan.
              </p>

              <div className="w-full mb-8">
                {inputBox}
              </div>
            </div>
          </main>
        ) : (
          /* CHAT STREAM */
          <div className="flex-1 flex flex-col min-h-0 relative z-10">
            <main className="flex-1 overflow-y-auto px-6 py-6">
              <div className="max-w-3xl mx-auto w-full space-y-6">
                {messages.map((m, idx) =>
                  m.role === 'user' ? (
                    <div key={idx} className="flex justify-end w-full">
                      <div className="max-w-[80%] bg-gradient-to-r from-cyan-950/80 to-teal-950/80 border border-cyan-500/40 text-gray-100 rounded-2xl px-5 py-3.5 text-[15px] leading-7 shadow-[0_0_20px_rgba(6,182,212,0.15)] whitespace-pre-wrap">
                        {m.content}
                      </div>
                    </div>
                  ) : (
                    <div key={idx} className="flex gap-4 items-start w-full">
                      <AiAvatar />
                      <div className="flex-1 min-w-0 bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl p-5 text-[15px] leading-7 text-gray-200 shadow-[0_0_25px_rgba(6,182,212,0.1)]">
                        <MarkdownMessage content={m.content ?? ''} />

                        {m.type === 'rag' && m.citations?.length > 0 && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {m.citations.slice(0, 3).map((c: any, i: number) => (
                              <span key={i} title={c.text} className="text-[11px] bg-cyan-950/40 border border-cyan-500/30 text-cyan-200 px-2.5 py-0.5 rounded-full cursor-help">
                                📄 {c.filename} · Hal. {c.page}
                              </span>
                            ))}
                          </div>
                        )}

                        {m.codeBlocks?.length > 0 && (
                          <div className="flex items-center justify-between gap-3 mt-4 pt-3 border-t border-cyan-500/20">
                            <span className="text-[11px] font-mono text-cyan-400 truncate" title={m.codeBlocks.map((b: CodeBlock) => suggestFileName(b, m.question ?? '').name).join(', ')}>
                              📦 {m.codeBlocks.map((b: CodeBlock) => suggestFileName(b, m.question ?? '').name).join(', ')}
                            </span>
                            <button
                              onClick={() => launchToWorkspace(m.codeBlocks, m.question ?? '')}
                              className="shrink-0 flex items-center gap-1.5 bg-gradient-to-r from-cyan-500 to-teal-400 text-gray-950 font-bold px-3.5 py-2 rounded-xl text-xs shadow-[0_0_15px_rgba(6,182,212,0.4)] transition hover:opacity-90 cursor-pointer"
                            >
                              <Rocket size={14} />
                              <span>Buka di Workspace</span>
                            </button>
                          </div>
                        )}

                        {m.verification && (
                          <div className={`mt-2 text-[11px] font-mono ${m.verification.status === 'verified' ? 'text-emerald-400' : 'text-amber-300'}`}>
                            {m.verification.status === 'verified'
                              ? `✓ Teruji ${m.verification.passed}/${m.verification.total} tes`
                              : `⚠ Lolos ${m.verification.passed}/${m.verification.total} tes, periksa sebelum dipakai`}
                          </div>
                        )}

                      </div>
                    </div>
                  )
                )}

                {loading && (
                  <div className="flex gap-4 items-center">
                    <AiAvatar />
                    {/* Indikator "sedang mengetik": tiga titik berkedip, tanpa teks */}
                    <div className="flex items-center gap-1.5 px-2 py-3" aria-label="Sedang menjawab">
                      {[0, 150, 300].map((delay) => (
                        <span
                          key={delay}
                          className="w-2 h-2 rounded-full bg-cyan-300/80 animate-bounce"
                          style={{ animationDelay: `${delay}ms`, animationDuration: '1s' }}
                        />
                      ))}
                    </div>
                  </div>
                )}

                <div ref={bottomRef} />
              </div>
            </main>

            <div className="shrink-0 bg-[#060913] border-t border-cyan-500/10 pt-3 pb-4 px-6 z-20">
              <div className="max-w-3xl mx-auto w-full">
                {inputBox}
                <p className="text-center text-[11px] text-cyan-500/60 mt-2.5">
                  Prometheus bisa keliru. Tinjau kode sebelum dipakai di sistem sungguhan.
                </p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}