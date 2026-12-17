"use client";
import React, { createContext, useContext, useEffect, useState } from 'react';

export interface WorkspaceFiles {
  [filename: string]: string;
}

interface WorkspaceContextType {
  files: WorkspaceFiles;
  setFiles: React.Dispatch<React.SetStateAction<WorkspaceFiles>>;
  activeFile: string;
  setActiveFile: (file: string) => void;
  updateFileContent: (filename: string, content: string) => void;
  addFiles: (newFiles: WorkspaceFiles) => void;
}

const WorkspaceContext = createContext<WorkspaceContextType | undefined>(undefined);

// Kunci penyimpanan di browser
const FILES_KEY = 'prometheus.workspace.files.v1';
const ACTIVE_KEY = 'prometheus.workspace.active.v1';
const PENDING_KEY = 'prometheus.pendingFile.v1'; // diisi oleh tombol "Buka di Workspace" di Agent Run

const defaultFiles: WorkspaceFiles = {
  'main.py': '# Prometheus AI Workspace\nprint("Hello dari Prometheus Workspace")',
};

export const WorkspaceProvider = ({ children }: { children: React.ReactNode }) => {
  const [files, setFiles] = useState<WorkspaceFiles>(defaultFiles);
  const [activeFile, setActiveFile] = useState<string>('main.py');
  const [loaded, setLoaded] = useState(false);

  // 1. Saat aplikasi dibuka: muat file yang tersimpan, lalu gabungkan file titipan dari Agent Run (kalau ada)
  useEffect(() => {
    let nextFiles = defaultFiles;
    let nextActive = 'main.py';
    try {
      const saved = localStorage.getItem(FILES_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) nextFiles = parsed;
      }
      const savedActive = localStorage.getItem(ACTIVE_KEY);
      if (savedActive && nextFiles[savedActive] !== undefined) nextActive = savedActive;

      const pending = localStorage.getItem(PENDING_KEY);
      if (pending) {
        localStorage.removeItem(PENDING_KEY);
        const { name, code } = JSON.parse(pending);
        if (typeof name === 'string' && typeof code === 'string') {
          nextFiles = { ...nextFiles, [name]: code };
          nextActive = name;
        }
      }
    } catch {
      // localStorage tidak tersedia / data rusak: pakai file bawaan
    }
    setFiles(nextFiles);
    setActiveFile(nextActive);
    setLoaded(true);
  }, []);

  // 2. Setiap ada perubahan: simpan ke browser (baru setelah data lama selesai dimuat)
  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(FILES_KEY, JSON.stringify(files));
      localStorage.setItem(ACTIVE_KEY, activeFile);
    } catch {}
  }, [files, activeFile, loaded]);

  const updateFileContent = (filename: string, content: string) => {
    setFiles(prev => ({ ...prev, [filename]: content }));
  };

  // Menambahkan file TANPA menghapus file yang sudah ada
  const addFiles = (newFiles: WorkspaceFiles) => {
    setFiles(prev => ({ ...prev, ...newFiles }));
    const firstKey = Object.keys(newFiles)[0];
    if (firstKey) setActiveFile(firstKey);
  };

  return (
    <WorkspaceContext.Provider value={{ files, setFiles, activeFile, setActiveFile, updateFileContent, addFiles }}>
      {children}
    </WorkspaceContext.Provider>
  );
};

export const useWorkspace = () => {
  const context = useContext(WorkspaceContext);
  if (!context) throw new Error('useWorkspace harus di dalam WorkspaceProvider');
  return context;
};