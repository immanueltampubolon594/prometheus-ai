"use client";
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Home, Code, FolderOpen, Bot, Sparkles, PanelLeftClose, MessageSquare, Trash2, Plus, FileText
} from 'lucide-react';
import {
  ChatThread, loadThreads, deleteThread, getActiveThreadId, setActiveThreadId,
  onThreadsChange, onActiveThreadChange,
} from '@/lib/chatHistory';

// Waktu relatif singkat: "baru saja", "5 mnt", "3 jam", "2 hari"
const timeAgo = (ts: number) => {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'baru saja';
  if (s < 3600) return `${Math.floor(s / 60)} mnt`;
  if (s < 86400) return `${Math.floor(s / 3600)} jam`;
  return `${Math.floor(s / 86400)} hari`;
};

export const Sidebar = () => {
  const pathname = usePathname();
  const router = useRouter();

  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  // Riwayat dibaca dari browser setelah halaman tampil (menghindari beda tampilan server vs browser)
  useEffect(() => {
    const refresh = () => {
      setThreads(loadThreads());
      setActiveId(getActiveThreadId());
    };
    refresh();
    const offThreads = onThreadsChange(refresh);
    const offActive = onActiveThreadChange(refresh);
    return () => { offThreads(); offActive(); };
  }, []);

  const coreMenus = [
    { icon: <Home size={19} />, href: '/', label: 'Command Hub' },
    { icon: <Bot size={19} />, href: '/agent', label: 'Agent Run' },
    { icon: <Code size={19} />, href: '/code', label: 'Code Workspace' },
    { icon: <FolderOpen size={19} />, href: '/rag', label: 'Repository / Files' },
  ];

  const openThread = (id: string | null) => {
    setActiveThreadId(id);
    if (pathname !== '/') router.push('/');
  };

  const removeThread = (e: React.MouseEvent, thread: ChatThread) => {
    e.stopPropagation();
    if (window.confirm(`Hapus percakapan "${thread.title}"?`)) deleteThread(thread.id);
  };

  return (
    <aside className="w-[240px] bg-[#050811] border-r border-cyan-500/20 flex flex-col py-6 px-4 h-screen sticky top-0 z-50 shrink-0 select-none">

      {/* BAGIAN ATAS: LOGO, VERSI, MENU */}
      <div className="flex flex-col space-y-6 shrink-0">
        <div className="flex items-center justify-between px-2">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-400 to-teal-500 text-gray-950 flex items-center justify-center shadow-[0_0_20px_rgba(6,182,212,0.4)]">
              <Sparkles size={22} className="stroke-[2.5]" />
            </div>
            <div>
              <h2 className="text-white font-extrabold tracking-wider text-sm">PROMETHEUS</h2>
              <p className="text-[10px] text-cyan-400/80 font-medium tracking-wider uppercase whitespace-nowrap">Developer Copilot</p>      </div>
          </div>
          <button className="text-gray-500 hover:text-cyan-400 transition cursor-pointer">
            <PanelLeftClose size={18} />
          </button>
        </div>

        <nav className="flex flex-col space-y-2">
          {coreMenus.map((item, idx) => {
            const isActive = pathname === item.href;
            return (
              <Link
                key={idx}
                href={item.href}
                className={`relative flex items-center gap-3.5 px-4 py-3 rounded-2xl transition-all group ${
                  isActive
                    ? 'text-cyan-300 bg-cyan-950/50 border border-cyan-500/40 shadow-[0_0_15px_rgba(6,182,212,0.2)] font-medium'
                    : 'text-gray-400 hover:text-cyan-100 hover:bg-cyan-950/20'
                }`}
              >
                {isActive && (
                  <span className="absolute left-0 top-2.5 bottom-2.5 w-1 bg-cyan-400 rounded-r-full shadow-[0_0_8px_rgba(6,182,212,0.8)]" />
                )}
                <span className={isActive ? 'text-cyan-400' : 'text-gray-400 group-hover:text-cyan-300'}>
                  {item.icon}
                </span>
                <span className="text-sm tracking-wide">{item.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      {/* BAGIAN TENGAH: RIWAYAT PERCAKAPAN (bisa digulir) */}
      <div className="flex-1 min-h-0 flex flex-col mt-6 pt-4 border-t border-cyan-500/20">
        <div className="flex items-center justify-between px-2 mb-2 shrink-0">
          <span className="text-[11px] font-bold uppercase tracking-wider text-gray-500">Riwayat</span>
          <button
            onClick={() => openThread(null)}
            title="Percakapan baru"
            className="p-1 rounded-lg text-cyan-400 hover:text-white hover:bg-cyan-950/40 transition cursor-pointer"
          >
            <Plus size={15} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto space-y-1 pr-1">
          {threads.length === 0 ? (
            <p className="px-3 py-2 text-xs text-gray-600">Belum ada percakapan.</p>
          ) : (
            threads.map((t) => {
              const isActive = t.id === activeId && pathname === '/';
              return (
                <div
                  key={t.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openThread(t.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter') openThread(t.id); }}
                  className={`group flex items-center gap-2.5 px-3 py-2 rounded-xl cursor-pointer transition ${
                    isActive ? 'bg-cyan-950/50 text-cyan-100' : 'text-gray-400 hover:bg-cyan-950/20 hover:text-gray-200'
                  }`}
                >
                  {t.attachedFile
                    ? <FileText size={14} className="text-cyan-400 shrink-0" />
                    : <MessageSquare size={14} className="text-gray-500 shrink-0" />}
                  <div className="flex-1 min-w-0">
                    <div className="text-xs truncate">{t.title}</div>
                    <div className="text-[10px] text-gray-600">{timeAgo(t.updatedAt)}</div>
                  </div>
                  <button
                    onClick={(e) => removeThread(e, t)}
                    title="Hapus percakapan"
                    className="opacity-0 group-hover:opacity-100 p-1 rounded-lg text-gray-500 hover:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* BAGIAN BAWAH: PROFIL USER */}
      <div className="pt-4 mt-4 border-t border-cyan-500/20 shrink-0">
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-2xl bg-[#0d1322]/80 border border-cyan-500/20 shadow-inner">
          <div className="relative w-10 h-10 rounded-xl bg-gradient-to-tr from-cyan-500 to-teal-400 text-gray-950 font-bold flex items-center justify-center shadow-[0_0_15px_rgba(6,182,212,0.4)]">
            I
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-sm font-bold text-white truncate">Immanuel</span>
        
          </div>
        </div>
      </div>

    </aside>
  );
};