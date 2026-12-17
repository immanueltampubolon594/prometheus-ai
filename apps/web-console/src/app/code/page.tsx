"use client";
import React, { useState, useEffect } from 'react';
import { Sidebar } from '@/components/Sidebar';
import { useWorkspace } from '@/context/WorkspaceContext';
import { 
  Code, Play, Terminal, Loader2, CheckCircle2, 
  Copy, FileCode, FolderTree, Info, XCircle, Download, Trash2
} from 'lucide-react';

// Import untuk Syntax Highlighting PrismJS
import Editor from 'react-simple-code-editor';
import prism from 'prismjs';
import 'prismjs/components/prism-python';
import 'prismjs/themes/prism-tomorrow.css'; // Tema gelap ala VS Code

const API_BASE = 'http://localhost:8000';

export default function CodeWorkspacePage() {
  const { files, setFiles, activeFile, setActiveFile, updateFileContent, addFiles } = useWorkspace();

  // Hapus satu file dari Workspace (dengan konfirmasi). Kalau semua terhapus, dibuat main.py kosong.
  const deleteFile = (name: string) => {
    if (!window.confirm(`Hapus ${name} dari Workspace?`)) return;
    const next = { ...files };
    delete next[name];
    if (Object.keys(next).length === 0) next['main.py'] = '';
    setFiles(next);
    if (activeFile === name) setActiveFile(Object.keys(next)[0]);
  };
  
  const [code, setCode] = useState('');
  const [output, setOutput] = useState(`$ Klik 'Run Code' untuk menjalankan file aktif.`);   // versi teks (untuk Export)
  // Hasil run terstruktur untuk ditampilkan rapi di terminal
  const [run, setRun] = useState<null | {
    header: string; stdout: string; stderr: string; failed: boolean; tips: string[];
    demo?: { steps: { label: string; ok: boolean; summary: string; response: string }[]; duration_ms: number };
  }>(null);
  const [openStep, setOpenStep] = useState<number | null>(null);
  const [showLog, setShowLog] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [creatingFile, setCreatingFile] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  // Info nyata dari run terakhir (diisi dari respons /api/v1/sandbox/run)
  const [lastRun, setLastRun] = useState<{ ok: boolean; text: string; python: string } | null>(null);

  // Membuat file baru dari kolom input di panel Files
  const createFile = () => {
    const name = newFileName.trim();
    if (!name) { setCreatingFile(false); return; }
    if (files[name] !== undefined) { alert('File dengan nama itu sudah ada.'); return; }
    addFiles({ [name]: '' });
    setActiveFile(name);
    setNewFileName('');
    setCreatingFile(false);
  };

  const cancelCreateFile = () => {
    setCreatingFile(false);
    setNewFileName('');
  };

  // Sinkronisasi teks editor saat activeFile dari Shared State berubah
  useEffect(() => {
    if (files[activeFile] !== undefined) {
      setCode(files[activeFile]);
    }
  }, [activeFile, files]);

  const handleCodeChange = (newVal: string) => {
    setCode(newVal);
    updateFileContent(activeFile, newVal);
  };

  // Jalankan kode di editor APA ADANYA lewat endpoint sandbox (tanpa model AI)
  // Jalankan file aktif. Untuk file hasil Agent Run, backend otomatis menyiapkan server tiruan
  // skenario itu dan menjalankan contoh pemakaiannya.
  const handleRunCode = async () => {
    setLoading(true);
    setRun(null);
    setOpenStep(null);
    setOutput(`$ python ${activeFile}\nMenjalankan kode...`);
    try {
      const res = await fetch(`${API_BASE}/api/v1/sandbox/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, filename: activeFile, timeout_sec: 10 })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `HTTP ${res.status}`);

      let text = data.scenario_title
        ? `$ python ${data.filename}  (contoh pemakaian dengan server tiruan ${data.scenario_title})\n\n`
        : `$ python ${data.filename}\n`;
      if (data.stdout) text += data.stdout;
      if (data.stderr) text += (text.endsWith('\n') ? '' : '\n') + data.stderr;
      if (!data.stdout && !data.stderr) text += '(program tidak mencetak output)\n';

      const seconds = (data.duration_ms / 1000).toFixed(2);
      const status = data.timed_out
        ? `✖ Dihentikan: melebihi batas ${data.timeout_sec} detik`
        : data.exit_code === 0
          ? '✔ Selesai (exit code 0)'
          : `✖ Gagal (exit code ${data.exit_code})`;
      text += `\n${status} • ${seconds}s • Python ${data.python_version}`;
      setLastRun({ ok: !data.timed_out && data.exit_code === 0, text: `Run terakhir: ${status} • ${seconds}s`, python: data.python_version });

      if (data.stderr?.includes('EOFError')) {
        text += `\n\nTips: program memakai input(), sedangkan sandbox tidak punya keyboard. Ganti input() dengan nilai tetap, misalnya bilangan = 17.`;
      }
      if (data.timed_out) {
        text += `\n\nTips: cek perulangan tanpa akhir, sleep yang lama, atau request jaringan yang menggantung.`;
      }
      setOutput(text);

      const tips: string[] = [];
      if (data.stderr?.includes('EOFError')) tips.push('Program memakai input(), sedangkan sandbox tidak punya keyboard. Ganti input() dengan nilai tetap.');
      if (data.timed_out) tips.push('Cek perulangan tanpa akhir, sleep yang lama, atau request jaringan yang menggantung.');
      const failed = data.timed_out || data.exit_code !== 0;
      setRun({
        header: data.scenario_title ? `$ python ${data.filename}  ·  server tiruan ${data.scenario_title}` : `$ python ${data.filename}`,
        stdout: data.stdout || '',
        stderr: data.stderr || '',
        failed,
        tips,
        demo: data.demo,
      });
      // Log program dibuka otomatis kalau program gagal atau tidak ada output lain
      setShowLog(failed || (!data.demo && !data.stdout));
    } catch (err: any) {
      setRun(null);
      setOutput(`❌ Gagal menjalankan: ${err?.message === 'Failed to fetch' ? 'Backend (port 8000) tidak bisa dihubungi.' : err?.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const lineCount = code.split('\n').length;

  // Simpan isi terminal sebagai file .txt (benar-benar mengunduh, bukan alert)
  const handleExport = () => {
    const blob = new Blob([output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `output_${activeFile.replace(/\.[^.]+$/, '')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex h-screen overflow-hidden bg-[#060913] text-gray-100 font-sans">
      <Sidebar />
      
      <div className="flex-1 flex flex-col h-screen overflow-hidden bg-[#060913] relative">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0e1628_1px,transparent_1px),linear-gradient(to_bottom,#0e1628_1px,transparent_1px)] bg-[size:3.5rem_3.5rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_40%,#000_70%,transparent_100%)] pointer-events-none opacity-60" />

        {/* Top Header */}
        <header className="px-6 py-3.5 flex items-center justify-between border-b border-cyan-500/20 bg-[#080c14]/90 backdrop-blur-md shrink-0 z-10">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-cyan-950/60 border border-cyan-500/40 flex items-center justify-center shadow-[0_0_15px_rgba(6,182,212,0.3)]">
              <Code size={18} className="text-cyan-400" />
            </div>
            <div>
              <h1 className="text-base font-bold text-white tracking-wide flex items-center gap-2">
                Code Workspace
              </h1>
              <p className="text-[11px] text-cyan-400/80">
                Edit dan jalankan kode Python, termasuk hasil dari Agent Run
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={handleRunCode}
              disabled={loading}
              className="flex items-center gap-2 bg-gradient-to-r from-cyan-500 to-teal-400 hover:opacity-90 disabled:opacity-50 text-gray-950 font-bold px-4.5 py-2 rounded-xl text-xs shadow-[0_0_20px_rgba(6,182,212,0.4)] transition cursor-pointer"
            >
              {loading ? <Loader2 size={15} className="animate-spin" /> : <Play size={15} className="fill-gray-950" />}
              <span>Run Code</span>
            </button>
          </div>
        </header>

        {/* Main Split Layout */}
        <div className="flex-1 flex overflow-hidden relative z-10 p-4 gap-4">
          
          {/* File Explorer Kiri */}
          <div className="hidden xl:flex w-48 bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-3 flex-col shrink-0 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between mb-3 px-1">
              <span className="text-xs font-bold uppercase tracking-wider text-gray-400">Files & Workspace</span>
            <button
              title="Buat file baru"
              onClick={() => setCreatingFile(true)}
              className="text-cyan-400 hover:text-white text-sm font-bold cursor-pointer"
            >
              +
            </button>
            </div>
            
            <div className="text-xs font-mono text-cyan-300 mb-2 flex items-center gap-1.5 px-2 py-1">
              <FolderTree size={14} /> src/
            </div>

            <div className="flex flex-col space-y-1 pl-2">
              {creatingFile && (
                <input
                  autoFocus
                  value={newFileName}
                  onChange={(e) => setNewFileName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') createFile();
                    if (e.key === 'Escape') cancelCreateFile();
                  }}
                  onBlur={() => (newFileName.trim() ? createFile() : cancelCreateFile())}
                  placeholder="nama_file.py"
                  className="mb-1 px-3 py-2 rounded-xl text-xs font-mono bg-[#060913] border border-cyan-400/60 text-cyan-100 placeholder-gray-600 focus:outline-none focus:shadow-[0_0_10px_rgba(6,182,212,0.4)]"
                />
              )}
              {Object.keys(files).map((filename) => (
                <div
                  key={filename}
                  className={`group flex items-center gap-2 px-3 py-2 rounded-xl text-xs font-mono transition ${
                    activeFile === filename
                      ? 'bg-cyan-950/80 text-cyan-200 border border-cyan-500/40 shadow-inner'
                      : 'text-gray-400 hover:bg-cyan-950/20 hover:text-gray-200'
                  }`}
                >
                  <button onClick={() => setActiveFile(filename)} className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer" title={filename}>
                    <FileCode size={14} className="text-cyan-400 shrink-0" />
                    <span className="truncate">{filename}</span>
                  </button>
                  <button
                    onClick={() => deleteFile(filename)}
                    title={`Hapus ${filename}`}
                    className="shrink-0 text-gray-500 hover:text-rose-400 opacity-0 group-hover:opacity-100 transition cursor-pointer"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>

            <div className="mt-auto pt-4 border-t border-cyan-500/20">
              <span className="text-[11px] font-bold uppercase tracking-wider text-gray-400 block mb-2">Environment</span>
              <div className="bg-[#060913] border border-cyan-500/20 rounded-xl p-2.5 text-xs font-mono text-gray-300">
                <div className="text-cyan-400 font-semibold">{lastRun ? `Python ${lastRun.python}` : 'Python (lokal)'}</div>
                <div className="text-[10px] text-gray-500">Proses terpisah di server lokal, batas 10 detik</div>
              </div>
            </div>
          </div>

          {/* Editor & Terminal */}
          <div className="flex-1 min-w-0 grid grid-cols-1 lg:grid-cols-[3fr_2fr] gap-4 overflow-hidden">
            
            {/* Code Editor dengan Syntax Highlighting */}
            <div className="flex flex-col min-w-0 bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl overflow-hidden shadow-xl backdrop-blur-md">
              <div className="px-4 py-3 bg-[#080c14] border-b border-cyan-500/20 flex items-center justify-between text-xs font-mono text-cyan-300 shrink-0">
                <span className="flex items-center gap-2"><FileCode size={14} className="text-cyan-400" /> {activeFile}</span>
                <div className="flex items-center gap-2">
                  <button onClick={handleCopy} title="Copy Code" className="flex items-center gap-1 bg-white/5 hover:bg-white/15 px-2.5 py-1 rounded-lg text-[11px] text-gray-300 transition cursor-pointer">
                    {copied ? <CheckCircle2 size={12} className="text-emerald-400" /> : <Copy size={12} />}
                    <span className="whitespace-nowrap">{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              <div className="px-4 py-1.5 bg-[#0a0f1d] border-b border-cyan-500/10 text-[11px] font-mono text-gray-400 flex justify-between">
                <span>{lineCount} baris</span>
              </div>

              {/* Editor Area dengan PrismJS Highlighting */}
              <div className="flex-1 flex overflow-auto bg-[#070b14]/90 font-mono relative">
                {/* Line Numbers */}
                <div className="py-4 px-3 bg-[#050811]/60 border-r border-cyan-500/10 text-right text-gray-600 select-none shrink-0 sticky left-0 z-10" style={{ fontSize: 13, lineHeight: '21px' }}>
                  {Array.from({ length: lineCount }).map((_, i) => (
                    <div key={i}>{i + 1}</div>
                  ))}
                </div>
                
                {/* Code Highlighter Editor */}
                <div className="flex-1 min-w-max">
                  <Editor
                    value={code}
                    onValueChange={handleCodeChange}
                    highlight={(code) => prism.highlight(code, prism.languages.python, 'python')}
                    padding={16}
                    style={{
                      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                      fontSize: 13,
                      backgroundColor: 'transparent',
                      color: '#e2e8f0',
                      minHeight: '100%',
                      lineHeight: '21px',
                      whiteSpace: 'pre',
                    }}
                    textareaClassName="!whitespace-pre"
                    preClassName="!whitespace-pre"
                  />
                </div>
              </div>

              <div className={`px-4 py-2.5 bg-[#080c14] border-t border-cyan-500/20 text-[11px] font-mono flex items-center gap-1.5 shrink-0 ${lastRun ? (lastRun.ok ? 'text-emerald-400' : 'text-rose-400') : 'text-gray-500'}`}>
                {lastRun ? (lastRun.ok ? <CheckCircle2 size={13} className="shrink-0" /> : <XCircle size={13} className="shrink-0" />) : <Info size={13} className="shrink-0" />}
                <span className="truncate">{lastRun ? lastRun.text : 'Belum dijalankan. Klik Run Code untuk menguji file ini.'}</span>
              </div>
            </div>

            {/* Terminal Output */}
            <div className="flex flex-col min-w-0 bg-[#050811] border border-cyan-500/30 rounded-2xl overflow-hidden shadow-xl">
              <div className="px-4 py-3 bg-[#080c14] border-b border-cyan-500/20 flex items-center justify-between text-xs font-mono text-emerald-400 shrink-0">
                <span className="flex items-center gap-2"><Terminal size={14} /> TERMINAL OUTPUT</span>
                <div className="flex items-center gap-2">
                  <button onClick={() => { setRun(null); setOutput('Terminal dibersihkan.'); }} className="text-[11px] bg-white/5 hover:bg-white/10 px-2.5 py-1 rounded-lg text-gray-300 transition cursor-pointer">
                    Clear Log
                  </button>
                  <button onClick={handleExport} className="flex items-center gap-1 text-[11px] bg-white/5 hover:bg-white/10 px-2.5 py-1 rounded-lg text-gray-300 transition cursor-pointer">
                    <Download size={12} /> Export .txt
                  </button>
                </div>
              </div>


             <div className="flex-1 p-4 font-mono text-xs text-gray-100 overflow-y-auto leading-relaxed">
                {!run ? (
                  <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{output}</div>
                ) : (
                  <div className="space-y-3">
                    <div className="text-gray-500 [overflow-wrap:anywhere]">{run.header}</div>

                    {run.demo ? (
                      // Ringkasan contoh pemakaian: satu baris per langkah, klik untuk melihat respons lengkap
                      <div className="space-y-1">
                        {run.demo.steps.map((s, i) => (
                          <div key={i}>
                            <button onClick={() => setOpenStep(openStep === i ? null : i)}
                              className="w-full flex items-start gap-2 text-left rounded-lg px-2 py-1.5 hover:bg-white/5 cursor-pointer">
                              <span className={s.ok ? 'text-emerald-400' : 'text-rose-400'}>{s.ok ? '✓' : '✗'}</span>
                              <span className="min-w-0 flex-1">
                                <span className="text-gray-200">{s.label}</span>
                                <span className={`block [overflow-wrap:anywhere] ${s.ok ? 'text-gray-400' : 'text-rose-300'}`}>{s.summary}</span>
                              </span>
                              <span className="text-gray-600 shrink-0">{openStep === i ? '▾' : '▸'}</span>
                            </button>
                            {openStep === i && (
                              <pre className="ml-6 mt-1 mb-2 p-2 rounded-lg bg-white/5 text-[11px] text-gray-300 whitespace-pre-wrap [overflow-wrap:anywhere]">{s.response}</pre>
                            )}
                          </div>
                        ))}
                        <div className={`pt-2 ${run.demo.steps.every(s => s.ok) ? 'text-emerald-400' : 'text-amber-300'}`}>
                          {run.demo.steps.filter(s => s.ok).length}/{run.demo.steps.length} sesuai harapan · {(run.demo.duration_ms / 1000).toFixed(2)} dtk
                        </div>
                      </div>
                    ) : run.stdout ? (
                      <div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-gray-100">{run.stdout}</div>
                    ) : !run.stderr ? (
                      <div className="text-gray-500">(program tidak mencetak output)</div>
                    ) : null}

                    {run.stderr && (
                      <div>
                        <button onClick={() => setShowLog(!showLog)}
                          className={`text-[11px] cursor-pointer ${run.failed ? 'text-rose-300' : 'text-gray-500 hover:text-gray-300'}`}>
                          {showLog ? '▾' : '▸'} {run.failed ? 'Error' : 'Log program'} ({run.stderr.trim().split('\n').length} baris)
                        </button>
                        {showLog && (
                          <pre className={`mt-1 p-2 rounded-lg bg-white/5 text-[11px] whitespace-pre-wrap [overflow-wrap:anywhere] ${run.failed ? 'text-rose-200' : 'text-gray-400'}`}>{run.stderr}</pre>
                        )}
                      </div>
                    )}

                    {run.tips.map((t, i) => <div key={i} className="text-amber-300/90">Tips: {t}</div>)}
                  </div>
                )}
              </div>

              <div className="px-4 py-2.5 bg-[#080c14] border-t border-cyan-500/20 text-xs text-cyan-300/80 flex items-center gap-2 shrink-0">
                <Info size={14} className="text-cyan-400 shrink-0" />
                <span>Run Code menjalankan file aktif sebagai proses Python terpisah di folder sementara (batas 10 detik).</span>
              </div>
            </div>

          </div>

        </div>
      </div>
    </div>
  );
}