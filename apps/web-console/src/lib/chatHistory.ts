// Penyimpanan riwayat percakapan di browser (localStorage).
// Dipakai bersama oleh Sidebar (daftar riwayat) dan halaman Command Hub (isi percakapan).

export type ChatThread = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: any[];
  attachedFile: string | null;
  selectedEngine: string;
};

const THREADS_KEY = 'prometheus.threads.v1';
const ACTIVE_KEY = 'prometheus.activeThread.v1';
const MAX_THREADS = 50;

// Dua jenis event: daftar riwayat berubah, atau percakapan aktif berganti
const THREADS_EVENT = 'prometheus:threads-changed';
const ACTIVE_EVENT = 'prometheus:active-thread-changed';

const isBrowser = () => typeof window !== 'undefined';

export const newThreadId = () =>
  isBrowser() && window.crypto?.randomUUID
    ? window.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export function loadThreads(): ChatThread[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(THREADS_KEY);
    const list = raw ? (JSON.parse(raw) as ChatThread[]) : [];
    return Array.isArray(list) ? list.sort((a, b) => b.updatedAt - a.updatedAt) : [];
  } catch {
    return [];
  }
}

function writeThreads(list: ChatThread[]) {
  try {
    window.localStorage.setItem(THREADS_KEY, JSON.stringify(list.slice(0, MAX_THREADS)));
  } catch {
    // Penyimpanan penuh atau diblokir browser: riwayat tidak tersimpan, aplikasi tetap jalan
  }
  window.dispatchEvent(new Event(THREADS_EVENT));
}

export function getThread(id: string): ChatThread | undefined {
  return loadThreads().find(t => t.id === id);
}

export function saveThread(thread: ChatThread) {
  if (!isBrowser()) return;
  const others = loadThreads().filter(t => t.id !== thread.id);
  writeThreads([thread, ...others].sort((a, b) => b.updatedAt - a.updatedAt));
}

export function deleteThread(id: string) {
  if (!isBrowser()) return;
  writeThreads(loadThreads().filter(t => t.id !== id));
  if (getActiveThreadId() === id) setActiveThreadId(null);
}

export function getActiveThreadId(): string | null {
  if (!isBrowser()) return null;
  try {
    return window.localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

export function setActiveThreadId(id: string | null) {
  if (!isBrowser()) return;
  try {
    if (id) window.localStorage.setItem(ACTIVE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_KEY);
  } catch {}
  window.dispatchEvent(new Event(ACTIVE_EVENT));
}

export function onThreadsChange(cb: () => void) {
  window.addEventListener(THREADS_EVENT, cb);
  return () => window.removeEventListener(THREADS_EVENT, cb);
}

export function onActiveThreadChange(cb: () => void) {
  window.addEventListener(ACTIVE_EVENT, cb);
  return () => window.removeEventListener(ACTIVE_EVENT, cb);
}

// Judul otomatis dari pertanyaan pertama
export function makeTitle(firstQuestion: string) {
  const clean = firstQuestion.replace(/\s+/g, ' ').trim();
  return clean.length > 48 ? `${clean.slice(0, 48)}…` : clean || 'Percakapan baru';
}