"use client";
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Sidebar } from '@/components/Sidebar';
import { useWorkspace } from '@/context/WorkspaceContext';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism';
import {
  Bot, Play, Loader2, BookOpen, PenLine, Wrench, FlaskConical, CheckCircle2, XCircle,
  AlertTriangle, Rocket, Timer, GitCompare, FileCode, Maximize2, X, ChevronRight,
} from 'lucide-react';

const API_BASE = 'http://localhost:8000';

type TestResult = { name: string; passed: boolean; detail: string };
type AgentEvent = { type: string; ts: number; [key: string]: any };
type Attempt = {
  attempt: number;
  phase: 'generate' | 'heal';
  code?: string;
  previous?: string | null;
  genMs?: number;
  results?: TestResult[];
  passed?: number;
  total?: number;
  testMs?: number;
};

const TEST_LABELS: Record<string, string> = {
  struktur: 'Struktur kode (fungsi wajib di level modul)',
  token: 'Minta access token (OAuth2)',
  transfer_sukses: 'Transfer Rp 2.500.000 diterima',
  referensi_duplikat: 'Referensi duplikat ditolak (409)',
  batas_nominal: 'Nominal di atas batas ditolak (422)',
  ongkir_reguler: 'Ongkir 1,25 kg REG benar',
  layanan_tidak_valid: 'Layanan tidak dikenal ditolak',
  buat_pengiriman: 'Pengiriman dibuat',
  lacak_paket: 'Paket bisa dilacak',
};

// Diff per baris sederhana (LCS) untuk membandingkan kode antar percobaan
type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };
function lineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split('\n'), b = newText.split('\n');
  const n = a.length, m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push({ kind: 'same', text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ kind: 'del', text: a[i] }); i++; }
    else { out.push({ kind: 'add', text: b[j] }); j++; }
  }
  while (i < n) out.push({ kind: 'del', text: a[i++] });
  while (j < m) out.push({ kind: 'add', text: b[j++] });
  return out;
}

const seconds = (ms?: number) => (ms === undefined ? '' : `${(ms / 1000).toFixed(1)} dtk`);

// Daftar skenario diambil dari backend (GET /api/v1/agent/scenarios), tidak ditulis ulang di sini
type Scenario = { key: string; title: string; task: string; doc: string; client_file: string; test_count: number; doc_indexed: boolean };

export default function AgentRunPage() {
  const router = useRouter();
  const { files, addFiles, setActiveFile } = useWorkspace();

  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [scenarioError, setScenarioError] = useState<string | null>(null);
  const [scenario, setScenario] = useState<string>('');
  const [task, setTask] = useState<string>('');   // instruksi tambahan (opsional)
  const [filename, setFilename] = useState<string>('');
  const changeScenario = (key: string, list: Scenario[] = scenarios) => {
    const sc = list.find(s => s.key === key);
    if (!sc) return;
    setScenario(sc.key);
    setFilename(sc.doc);
  };

  // Ambil daftar skenario dari backend saat halaman dibuka
  useEffect(() => {
    fetch(`${API_BASE}/api/v1/agent/scenarios`)
      .then(res => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
      .then((list: Scenario[]) => {
        setScenarios(list);
        // Pilih skenario pertama yang dokumennya sudah diunggah
        const first = list.find(s => s.doc_indexed) ?? list[0];
        if (first) changeScenario(first.key, list);
      })
      .catch(() => setScenarioError('Daftar skenario tidak bisa diambil. Pastikan backend (port 8000) menyala.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [maxAttempts, setMaxAttempts] = useState(6);

  const [running, setRunning] = useState(false);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [showDiff, setShowDiff] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);   // pengaturan teknis tersembunyi
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef<number>(0);
  const timelineEndRef = useRef<HTMLDivElement>(null);

  // Rangkum event menjadi data per percobaan
  const attempts = useMemo(() => {
    const map = new Map<number, Attempt>();
    for (const e of events) {
      if (!e.attempt) continue;
      const cur: Attempt = map.get(e.attempt) ?? { attempt: e.attempt, phase: 'generate' };
      if (e.type === 'thinking') cur.phase = e.phase;
      if (e.type === 'code') { cur.code = e.code; cur.previous = e.previous_code; cur.genMs = e.duration_ms; }
      if (e.type === 'test_result') { cur.results = e.results; cur.passed = e.passed; cur.total = e.total; cur.testMs = e.duration_ms; }
      map.set(e.attempt, cur);
    }
    return Array.from(map.values()).sort((x, y) => x.attempt - y.attempt);
  }, [events]);

  const done = events.find(e => e.type === 'done');
  const error = events.find(e => e.type === 'error');
  const retrieve = events.find(e => e.type === 'retrieve');
  const model = events.find(e => e.type === 'start')?.model;
  const lastEvent = events[events.length - 1];

  const current = attempts.find(a => a.attempt === selected) ?? attempts[attempts.length - 1];

  useEffect(() => { timelineEndRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [events.length]);

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setElapsed(Date.now() - startRef.current), 200);
    return () => clearInterval(id);
  }, [running]);

  const run = async () => {
    setEvents([]);
    setSavedToWorkspace(false);
    setSelected(null);
    setRunning(true);
    startRef.current = Date.now();
    setElapsed(0);
    try {
      const res = await fetch(`${API_BASE}/api/v1/agent/integrate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task, scenario, filename: filename.trim() || null, max_attempts: maxAttempts }),
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      // Baca event satu per satu selama agen bekerja (streaming)
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done: finished } = await reader.read();
        if (finished) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const evt = JSON.parse(line) as AgentEvent;
          setEvents(prev => [...prev, evt]);
        }
      }
    } catch (err: any) {
      setEvents(prev => [...prev, {
        type: 'error', ts: Date.now(),
        message: err?.message === 'Failed to fetch' ? 'Backend (port 8000) tidak bisa dihubungi.' : String(err?.message ?? err),
      }]);
    } finally {
      setRunning(false);
      setElapsed(Date.now() - startRef.current);
    }
  };

  // Simpan hasil agen ke Workspace (localStorage + state). Nama file sesuai skenario, isinya ditimpa versi terbaru.
  const clientFile: string = (events.find(e => e.type === 'start')?.client_file as string)
    ?? scenarios.find(s => s.key === scenario)?.client_file ?? 'client.py';
  const saveToWorkspace = (finalCode: string) => {
    const name = clientFile;
    try {
      const saved = JSON.parse(localStorage.getItem('prometheus.workspace.files.v1') || '{}');
      localStorage.setItem('prometheus.workspace.files.v1', JSON.stringify({ ...saved, [name]: finalCode }));
      localStorage.setItem('prometheus.workspace.active.v1', name);
    } catch {}
    addFiles({ [name]: finalCode });
    setActiveFile(name);
    return name;
  };

  // Otomatis: begitu agen selesai dan semua test lulus, kode langsung masuk Workspace
  const [savedToWorkspace, setSavedToWorkspace] = useState(false);
  useEffect(() => {
    if (done?.success && done?.final_code && !savedToWorkspace) {
      saveToWorkspace(done.final_code);
      setSavedToWorkspace(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  const openInWorkspace = () => {
    if (!done?.final_code) return;
    saveToWorkspace(done.final_code);
    router.push('/code');
  };

  // Satu baris di timeline
  const Step = ({ icon, tone, title, sub, active, children }: {
    icon: React.ReactNode; tone: 'cyan' | 'green' | 'red' | 'amber' | 'gray'; title: string; sub?: string; active?: boolean; children?: React.ReactNode;
  }) => {
    const colors = {
      cyan: 'text-cyan-300 border-cyan-500/40 bg-cyan-500/10',
      green: 'text-emerald-300 border-emerald-500/40 bg-emerald-500/10',
      red: 'text-rose-300 border-rose-500/40 bg-rose-500/10',
      amber: 'text-amber-300 border-amber-500/40 bg-amber-500/10',
      gray: 'text-gray-400 border-white/10 bg-white/5',
    }[tone];
    return (
      <div className="flex gap-3">
        <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${colors}`}>
          {active ? <Loader2 size={15} className="animate-spin" /> : icon}
        </div>
        <div className="flex-1 min-w-0 pb-4">
          <div className="text-sm text-gray-100">{title}</div>
          {sub && <div className="text-xs text-gray-500 mt-0.5">{sub}</div>}
          {children}
        </div>
      </div>
    );
  };

  // Isi panel kode (dipakai di panel biasa dan tampilan layar penuh)
  const renderCode = () => (
    <>
                {!current?.code ? (
                    <div className="h-full flex items-center justify-center text-sm text-gray-600">
                      {running ? (
                      <span className="flex items-center gap-1.5" aria-label="Sedang menulis kode">
                        {[0, 150, 300].map((delay) => (
                          <span key={delay} className="w-2 h-2 rounded-full bg-cyan-300/80 animate-bounce"
                            style={{ animationDelay: `${delay}ms`, animationDuration: '1s' }} />
                        ))}
                      </span>
                    ) : ''}
                    </div>
                  ) : showDiff && current.previous ? (
                    <pre className="text-[12.5px] leading-5 font-mono py-3">
                      {lineDiff(current.previous, current.code).map((d, i) => (
                        <div key={i} className={`px-4 whitespace-pre ${d.kind === 'add' ? 'bg-emerald-500/10 text-emerald-200' : d.kind === 'del' ? 'bg-rose-500/10 text-rose-300/80 line-through decoration-rose-500/40' : 'text-gray-400'}`}>
                          <span className="select-none inline-block w-4 text-gray-600">{d.kind === 'add' ? '+' : d.kind === 'del' ? '−' : ' '}</span>{d.text || ' '}
                        </div>
                      ))}
                    </pre>
                  ) : (
                    <SyntaxHighlighter language="python" style={oneDark} showLineNumbers
                      customStyle={{ margin: 0, background: 'transparent', fontSize: '12.5px', padding: '12px 0' }}>
                      {current.code}
                    </SyntaxHighlighter>
                  )}
    </>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-[#060913] text-gray-100 font-sans">
      <Sidebar />
      <div className="flex-1 flex flex-col h-screen min-w-0 relative">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0e1628_1px,transparent_1px),linear-gradient(to_bottom,#0e1628_1px,transparent_1px)] bg-[size:3.5rem_3.5rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_40%,#000_70%,transparent_100%)] pointer-events-none opacity-60" />

        {/* HEADER */}
        <header className="relative z-10 px-6 py-3.5 flex items-center justify-between border-b border-cyan-500/20 bg-[#080c14]/90 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-cyan-950/60 border border-cyan-500/40 flex items-center justify-center">
              <Bot size={18} className="text-cyan-400" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base font-bold text-white">Autonomous Integration Agent</h1>
            </div>
          </div>
          {(running || done) && (
            <div className="flex items-center gap-2 text-xs font-mono text-gray-300 bg-white/5 border border-white/10 px-3 py-1.5 rounded-xl">
              <Timer size={13} className="text-cyan-400" /> {(elapsed / 1000).toFixed(1)} dtk
            </div>
          )}
        </header>

        <div className="relative z-10 flex-1 min-h-0 grid grid-cols-1 xl:grid-cols-[minmax(340px,2fr)_minmax(0,3fr)] gap-4 p-4">

          {/* KIRI: FORM + TIMELINE */}
          <div className="flex flex-col min-h-0 min-w-0 gap-4">
            <div className="bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl p-4 space-y-4 shrink-0">
              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-gray-300">Skenario</label>
                <select
                  value={scenario}
                  onChange={(e) => changeScenario(e.target.value)}
                  disabled={running || scenarios.length === 0}
                  className="w-full bg-[#060913] border border-cyan-500/30 focus:border-cyan-400 rounded-xl px-3 py-2.5 text-sm text-gray-100 focus:outline-none disabled:opacity-50"
                >
                  {scenarios.length === 0 && <option value="">Memuat skenario...</option>}
                  {scenarios.map(s => (
                    <option key={s.key} value={s.key} disabled={!s.doc_indexed}>
                      {s.title}{s.doc_indexed ? '' : ' (dokumen belum diunggah)'}
                    </option>
                  ))}
                </select>
                {scenarios.length > 0 && !scenarios.some(s => s.doc_indexed) && (
                  <p className="text-xs text-amber-300">Belum ada dokumen skenario yang diunggah. Unggah PDF dokumentasinya di Repository / Files.</p>
                )}
                {scenarioError && <p className="text-xs text-rose-300">{scenarioError}</p>}
              </div>

              <div className="space-y-1.5">
                <label className="block text-sm font-medium text-gray-300">
                  Instruksi tambahan <span className="text-gray-500 font-normal">(opsional)</span>
                </label>
                <textarea
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  rows={2}
                  placeholder="Contoh: tambahkan logging di setiap request, pakai type hints lengkap"
                  disabled={running}
                  className="w-full resize-none bg-[#060913] border border-cyan-500/30 focus:border-cyan-400 rounded-xl px-3 py-2.5 text-sm text-gray-100 placeholder-gray-600 focus:outline-none disabled:opacity-50"
                />
              </div>

              {/* Pengaturan teknis disembunyikan; dokumen sudah otomatis mengikuti skenario */}
              <div>
                <button type="button" onClick={() => setShowAdvanced(!showAdvanced)}
                  className="flex items-center gap-1 text-xs text-gray-500 hover:text-gray-300 transition cursor-pointer">
                  <ChevronRight size={14} className={`transition-transform ${showAdvanced ? 'rotate-90' : ''}`} />
                  Pengaturan lanjutan
                </button>
                {showAdvanced && (
                  <div className="mt-3 grid grid-cols-[1fr_auto] gap-3">
                    <div className="space-y-1.5 min-w-0">
                      <label className="block text-xs text-gray-400">Dokumen sumber</label>
                      <input
                        value={filename}
                        onChange={(e) => setFilename(e.target.value)}
                        disabled={running}
                        className="w-full bg-[#060913] border border-cyan-500/30 rounded-xl px-3 py-2 text-xs text-gray-300 focus:outline-none disabled:opacity-50"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="block text-xs text-gray-400">Batas percobaan</label>
                      <select
                        value={maxAttempts}
                        onChange={(e) => setMaxAttempts(Number(e.target.value))}
                        disabled={running}
                        className="bg-[#060913] border border-cyan-500/30 rounded-xl px-3 py-2 text-xs text-gray-200 focus:outline-none disabled:opacity-50"
                      >
                        {[2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n} kali</option>)}
                      </select>
                    </div>
                  </div>
                )}
              </div>

              <button
                onClick={run}
                disabled={running || !scenario || !scenarios.find(s => s.key === scenario)?.doc_indexed}
                className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-cyan-500 to-teal-400 text-gray-950 font-bold py-2.5 rounded-xl text-sm disabled:opacity-40 disabled:cursor-not-allowed transition"
              >
                {running ? <Loader2 size={16} className="animate-spin" /> : <Play size={16} className="fill-gray-950" />}
                {running ? 'Agen sedang bekerja...' : 'Jalankan Agen'}
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto bg-[#0d1322]/60 border border-cyan-500/20 rounded-2xl p-4">
              <div className="text-sm font-medium text-gray-300 mb-3">Proses</div>
              {events.length === 0 && !running && (
                <p className="text-sm text-gray-500">Klik <span className="text-cyan-300">Jalankan Agen</span> untuk melihat agen membaca dokumentasi, menulis kode, menguji, dan memperbaiki dirinya sendiri.</p>
              )}

              {events.map((e, idx) => {
                const isLast = idx === events.length - 1 && running;
                switch (e.type) {
                  case 'start':
                    return <Step key={idx} icon={<Bot size={15} />} tone="gray" title="Agen dimulai" />;
                  case 'retrieve':
                    return (
                      <Step key={idx} icon={<BookOpen size={15} />} tone="cyan" title={`Membaca dokumentasi: ${e.sections.length} bagian relevan`}>
                        <div className="flex flex-wrap gap-1.5 mt-2">
                          {e.sections.map((s: any, i: number) => (
                            <span key={i} className="text-[11px] bg-cyan-950/40 border border-cyan-500/25 text-cyan-200 px-2 py-0.5 rounded-full">
                              {s.title} · Hal. {s.page}
                            </span>
                          ))}
                        </div>
                      </Step>
                    );
                  case 'thinking':
                    return (
                      <Step key={idx} active={isLast} icon={e.phase === 'heal' ? <Wrench size={15} /> : <PenLine size={15} />} tone={e.phase === 'heal' ? 'amber' : 'cyan'}
                        title={e.phase === 'heal'
                          ? `Percobaan ${e.attempt}: menganalisis test yang gagal dan memperbaiki kode`
                          : `Percobaan ${e.attempt}: menulis ${clientFile} dari dokumentasi`} />
                    );
                  case 'code': {
                    const lines = (e.code as string).split('\n').length;
                    const diff = e.previous_code ? lineDiff(e.previous_code, e.code) : null;
                    const add = diff?.filter(d => d.kind === 'add').length ?? 0;
                    const del = diff?.filter(d => d.kind === 'del').length ?? 0;
                    return (
                      <Step key={idx} icon={<FileCode size={15} />} tone="gray"
                        title={`${clientFile} ${e.phase === 'heal' ? 'diperbaiki' : 'ditulis'} (${lines} baris)`}
                        sub={`${seconds(e.duration_ms)}${e.metrics?.tokens_per_sec ? ` • ${e.metrics.tokens_per_sec} tokens/sec` : ''}`}>
                        {e.unchanged && (
                          <div className="mt-1.5 text-[11px] text-amber-300">⚠ Kode sama persis dengan percobaan sebelumnya. Agen akan diberi peringatan dan mencoba pendekatan lain.</div>
                        )}
                        {diff && !e.unchanged && (
                          <button onClick={() => { setSelected(e.attempt); setShowDiff(true); }} className="mt-1.5 text-[11px] font-mono">
                            <span className="text-emerald-400">+{add}</span> <span className="text-rose-400">−{del}</span>
                            <span className="text-gray-500"> baris • lihat diff</span>
                          </button>
                        )}
                      </Step>
                    );
                  }
                  case 'lookup':
                    return (
                      <Step key={idx} icon={<BookOpen size={15} />} tone="cyan" title="Mencari aturan di dokumentasi berdasarkan error">
                        <div className="mt-1.5 space-y-1.5">
                          {(e.items as any[]).map((it, i) => (
                            <div key={i} className="text-[11px]">
                              <div className="text-gray-400 truncate">“{it.error}”</div>
                              <div className="flex flex-wrap gap-1.5 mt-1">
                                {it.sections.map((sec: any, j: number) => (
                                  <span key={j} className="bg-cyan-950/40 border border-cyan-500/25 text-cyan-200 px-2 py-0.5 rounded-full">
                                    → {sec.title} · Hal. {sec.page}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </Step>
                    );
                  case 'structure_fail':
                    return (
                      <Step key={idx} icon={<AlertTriangle size={15} />} tone="red" title="Pemeriksaan struktur gagal (test tidak dijalankan)">
                        <div className="mt-1.5 space-y-1">
                          {(e.problems as TestResult[]).map((p, i) => (
                            <div key={i} className="text-[11px] font-mono text-rose-300/90 bg-rose-500/5 border border-rose-500/20 rounded-lg px-2 py-1.5">{p.detail}</div>
                          ))}
                        </div>
                      </Step>
                    );
                  case 'testing':
                    return <Step key={idx} active={isLast} icon={<FlaskConical size={15} />} tone="cyan" title={`Menjalankan acceptance test terhadap server tiruan ${(events.find(x => x.type === 'start')?.scenario_title as string) ?? ''}`} />;
                  case 'test_result': {
                    const ok = e.passed === e.total;
                    const firstFail = (e.results as TestResult[]).find(r => !r.passed);
                    return (
                      <Step key={idx} icon={ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />} tone={ok ? 'green' : 'red'}
                        title={`${e.passed}/${e.total} test lulus`} sub={seconds(e.duration_ms)}>
                        {e.repeated > 0 && (
                          <div className="mt-1.5 text-[11px] text-amber-300">⚠ Error sama seperti percobaan sebelumnya ({e.repeated + 1}x berturut-turut). Agen diberi peringatan keras dan diminta menulis ulang fungsi yang error.</div>
                        )}
                        {firstFail && (
                          <div className="mt-1.5 text-[11px] font-mono text-rose-300/90 bg-rose-500/5 border border-rose-500/20 rounded-lg px-2 py-1.5 break-words">
                            {firstFail.detail.slice(0, 220)}
                          </div>
                        )}
                      </Step>
                    );
                  }
                  case 'escalate':
                  case 'escalate_unavailable':
                    return null;   // pergantian model tidak ditampilkan ke pengguna
                  case 'revert':
                    return (
                      <Step key={idx} icon={<AlertTriangle size={15} />} tone="amber"
                        title={`Percobaan ${e.attempt} mundur, kembali ke kode percobaan ${e.best_attempt}`}
                        sub={`${e.reason} Perbaikan berikutnya berangkat dari kode terbaik.`} />
                    );
                  case 'done':
                    return (
                      <Step key={idx} icon={e.success ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />} tone={e.success ? 'green' : 'amber'}
                        title={e.success ? `Selesai: semua test lulus dalam ${e.attempts} percobaan` : `Berhenti setelah ${e.attempts} percobaan. Kode terbaik: percobaan ${e.best_attempt ?? '-'} (${e.best_passed ?? 0}/${e.total_tests ?? 4})`}
                        sub={`Total ${seconds(e.total_ms)}`} />
                    );
                  case 'error':
                    return <Step key={idx} icon={<AlertTriangle size={15} />} tone="red" title="Agen berhenti" sub={e.message} />;
                  default:
                    return null;
                }
              })}
              <div ref={timelineEndRef} />
            </div>
          </div>

          {/* KANAN: RINGKASAN + KODE + HASIL TEST */}
          <div className="flex flex-col min-h-0 min-w-0 gap-4">
            {done && (
              <div className={`shrink-0 rounded-2xl border px-5 py-4 flex items-center justify-between gap-4 ${done.success ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-amber-500/40 bg-amber-500/10'}`}>
                <div>
                  <div className={`text-lg font-bold ${done.success ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {done.success
                      ? `${attempts[attempts.length - 1]?.total ?? 0}/${attempts[attempts.length - 1]?.total ?? 0} test lulus`
                      : `${done.best_passed ?? attempts[attempts.length - 1]?.passed ?? 0}/${attempts[attempts.length - 1]?.total ?? 4} test lulus (kode terbaik: percobaan ${done.best_attempt ?? '-'})`}
                  </div>
                  {done.success && (
                    <div className="text-[11px] text-emerald-300/90 mt-0.5">✔ {clientFile} otomatis tersimpan di Code Workspace</div>
                  )}

                </div>
                <button onClick={openInWorkspace} className="shrink-0 flex items-center gap-1.5 bg-gradient-to-r from-cyan-500 to-teal-400 text-gray-950 font-bold px-3.5 py-2 rounded-xl text-xs">
                  <Rocket size={14} /> Buka di Workspace
                </button>
              </div>
            )}

            <div className="flex-1 min-h-0 flex flex-col bg-[#0d1322]/85 border border-cyan-500/30 rounded-2xl overflow-hidden">
              <div className="px-4 py-2.5 border-b border-cyan-500/20 flex items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  {attempts.length === 0 && <span className="text-xs text-gray-500">Kode akan muncul di sini</span>}
                  {attempts.map(a => {
                    const active = current?.attempt === a.attempt;
                    const ok = a.total !== undefined && a.passed === a.total;
                    return (
                      <button key={a.attempt} onClick={() => setSelected(a.attempt)}
                        className={`flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border whitespace-nowrap transition ${active ? 'border-cyan-400/60 bg-cyan-950/60 text-cyan-100' : 'border-white/10 text-gray-400 hover:text-gray-200'}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${a.total === undefined ? 'bg-gray-500' : ok ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                        Percobaan {a.attempt}
                        {a.total !== undefined && <span className="font-mono text-gray-500">{a.passed}/{a.total}</span>}
                      </button>
                    );
                  })}
                </div>
                {current?.code && (
                  <button onClick={() => setExpanded(true)} title="Perbesar kode"
                    className="shrink-0 flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-white/10 text-gray-400 hover:text-gray-200 transition">
                    <Maximize2 size={13} /> Perbesar
                  </button>
                )}
                {current?.previous && (
                  <button onClick={() => setShowDiff(!showDiff)}
                    className={`shrink-0 flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition ${showDiff ? 'border-cyan-400/60 text-cyan-200 bg-cyan-950/40' : 'border-white/10 text-gray-400'}`}>
                    <GitCompare size={13} /> Diff
                  </button>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-auto bg-[#060913]">
                {renderCode()}
              </div>

              {current?.results && (
                <div className="shrink-0 border-t border-cyan-500/20 px-3 py-2 space-y-1.5">
                  <div className="flex flex-wrap gap-1.5">
                    {current.results.map((r, i) => (
                      <span key={`${r.name}-${i}`} title={r.detail || undefined}
                        className={`inline-flex items-center gap-1 text-[11px] rounded-full border px-2 py-0.5 ${r.passed ? 'border-emerald-500/30 text-emerald-200 bg-emerald-500/5' : 'border-rose-500/30 text-rose-200 bg-rose-500/5'}`}>
                        {r.passed ? <CheckCircle2 size={12} className="text-emerald-400" /> : <XCircle size={12} className="text-rose-400" />}
                        {TEST_LABELS[r.name] ?? r.name}
                      </span>
                    ))}
                  </div>
                  {current.results.filter(r => !r.passed).slice(0, 1).map((r, i) => (
                    <div key={i} className="text-[11px] text-rose-300/80 font-mono truncate" title={r.detail}>✗ {r.detail}</div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Tampilan kode layar penuh */}
      {expanded && current?.code && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm p-6 flex" onClick={() => setExpanded(false)}>
          <div className="flex-1 min-w-0 flex flex-col bg-[#0d1322] border border-cyan-500/40 rounded-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="px-4 py-2.5 border-b border-cyan-500/20 flex items-center justify-between gap-3 shrink-0">
              <span className="text-sm font-mono text-cyan-200">{clientFile} · Percobaan {current.attempt}{showDiff && current.previous ? ' (diff)' : ''}</span>
              <div className="flex items-center gap-2">
                {current.previous && (
                  <button onClick={() => setShowDiff(!showDiff)}
                    className={`flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border transition ${showDiff ? 'border-cyan-400/60 text-cyan-200 bg-cyan-950/40' : 'border-white/10 text-gray-400'}`}>
                    <GitCompare size={13} /> Diff
                  </button>
                )}
                <button onClick={() => setExpanded(false)} title="Tutup"
                  className="flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg border border-white/10 text-gray-300 hover:text-white">
                  <X size={13} /> Tutup
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-auto bg-[#060913]">
              {renderCode()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}