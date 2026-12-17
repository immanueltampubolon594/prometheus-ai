"use client";
import React from 'react';
import { Sidebar } from '@/components/Sidebar';
import { 
  Cpu, ShieldCheck, Activity, Database, Zap, 
  Server, Flame, HardDrive, CheckCircle2, AlertTriangle, RefreshCw
} from 'lucide-react';

export default function TelemetryPage() {
  const auditLogs = [
    { time: '14:32:01', event: 'Python Sandbox Execution', status: 'Passed', threat: 'None (Safe Code)', latency: '34ms' },
    { time: '14:28:15', event: 'Prompt Injection Scan', status: 'Protected', threat: 'Blocked System Override', latency: '12ms' },
    { time: '14:15:40', event: 'RAG Qdrant Vector Query', status: 'Passed', threat: 'None (0 Leakage)', latency: '18ms' },
    { time: '13:58:22', event: 'Autonomous Swarm Loop', status: 'Passed', threat: 'Self-Healing 0 Errors', latency: '42ms' },
  ];

  return (
    <div className="flex h-screen overflow-hidden bg-[#060913] text-gray-100 font-sans">
      <Sidebar />

      <div className="flex-1 flex flex-col h-screen overflow-y-auto bg-[#060913] relative p-8">
        {/* Background Matrix Grid */}
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#0e1628_1px,transparent_1px),linear-gradient(to_bottom,#0e1628_1px,transparent_1px)] bg-[size:3.5rem_3.5rem] [mask-image:radial-gradient(ellipse_60%_50%_at_50%_40%,#000_70%,transparent_100%)] pointer-events-none opacity-60" />

        {/* Top Header */}
        <header className="flex items-center justify-between pb-6 border-b border-cyan-500/20 relative z-10">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-950/60 border border-cyan-500/40 flex items-center justify-center shadow-[0_0_15px_rgba(6,182,212,0.3)]">
              <Cpu className="text-cyan-400" size={22} />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-white tracking-wide">
                H200 Hardware Telemetry & Security Audits
              </h1>
              <p className="text-xs text-cyan-400/80">
                Live Sovereign Cluster Monitoring • Zero-Trust AI Guardrails Enforcement
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="flex items-center gap-2 text-xs font-mono bg-emerald-950/60 text-emerald-300 border border-emerald-500/30 px-3.5 py-1.5 rounded-xl shadow-[0_0_10px_rgba(16,185,129,0.2)]">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Cluster Healthy • All Nodes Operational
            </span>
            <button className="flex items-center gap-1.5 text-xs text-gray-300 bg-[#0d1322] hover:bg-cyan-950/40 border border-cyan-500/30 px-3 py-1.5 rounded-xl transition cursor-pointer">
              <RefreshCw size={13} className="text-cyan-400" /> Refresh Vitals
            </button>
          </div>
        </header>

        {/* Baris 1: Kartu Metrik Performa GPU H200 */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 my-6 relative z-10">
          
          {/* VRAM Usage */}
          <div className="bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-4 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between text-xs text-gray-400 mb-2 font-mono">
              <span>H200 HBM3e VRAM</span>
              <HardDrive size={15} className="text-cyan-400" />
            </div>
            <div className="text-2xl font-black text-white">18.4 <span className="text-sm font-normal text-gray-400">/ 141 GB</span></div>
            <div className="w-full bg-gray-800 rounded-full h-1.5 mt-3 overflow-hidden">
              <div className="bg-gradient-to-r from-cyan-500 to-teal-400 h-1.5 rounded-full" style={{ width: '13%' }} />
            </div>
            <span className="text-[10px] text-cyan-400/80 mt-1 block">13.04% Allocated • Safe Headroom</span>
          </div>

          {/* Inference Speed */}
          <div className="bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-4 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between text-xs text-gray-400 mb-2 font-mono">
              <span>Inference Speed</span>
              <Zap size={15} className="text-amber-400" />
            </div>
            <div className="text-2xl font-black text-white">78.4 <span className="text-sm font-normal text-gray-400">tok/sec</span></div>
            <div className="w-full bg-gray-800 rounded-full h-1.5 mt-3 overflow-hidden">
              <div className="bg-gradient-to-r from-amber-500 to-orange-400 h-1.5 rounded-full" style={{ width: '85%' }} />
            </div>
            <span className="text-[10px] text-emerald-400 mt-1 block">⚡ TensorRT-LLM Engine Active</span>
          </div>

          {/* Temperature & Power */}
          <div className="bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-4 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between text-xs text-gray-400 mb-2 font-mono">
              <span>Thermal & Power</span>
              <Flame size={15} className="text-rose-400" />
            </div>
            <div className="text-2xl font-black text-white">54°C <span className="text-sm font-normal text-gray-400">/ 310W</span></div>
            <div className="w-full bg-gray-800 rounded-full h-1.5 mt-3 overflow-hidden">
              <div className="bg-gradient-to-r from-teal-500 to-emerald-400 h-1.5 rounded-full" style={{ width: '45%' }} />
            </div>
            <span className="text-[10px] text-gray-400 mt-1 block">Fan: 42% • Power Cap: 700W</span>
          </div>

          {/* Sovereign Model Status */}
          <div className="bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-4 shadow-xl backdrop-blur-md">
            <div className="flex items-center justify-between text-xs text-gray-400 mb-2 font-mono">
              <span>Model Checkpoint</span>
              <Server size={15} className="text-purple-400" />
            </div>
            <div className="text-lg font-bold text-white truncate">Prometheus-7B-FT</div>
            <div className="text-xs text-cyan-300 font-mono mt-1">Loss: 1.127 (Converged)</div>
            <span className="text-[10px] text-purple-400 mt-2 block">Weights: On-Premise NVMe SSD</span>
          </div>

        </div>

        {/* Baris 2: Sertifikat Dataset & Detail Arsitektur */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 my-2 relative z-10">
          
          {/* Kolom Kiri: Detail Dataset Latihan Asli */}
          <div className="bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-5 shadow-xl backdrop-blur-md lg:col-span-1">
            <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
              <Database size={16} className="text-cyan-400" /> Sovereign Training Corpus
            </h3>
            <p className="text-xs text-gray-400 mb-4 leading-relaxed">
              Model dilatih mandiri pada kluster NVIDIA H200 menggunakan data rekayasa logika dan sintaks pemrograman:
            </p>
            <div className="space-y-3 font-mono text-xs">
              <div className="p-2.5 rounded-xl bg-[#060913] border border-cyan-500/20 flex justify-between">
                <span className="text-cyan-300">OpenOrca (Reasoning)</span>
                <span className="text-gray-400">300,000 baris</span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#060913] border border-cyan-500/20 flex justify-between">
                <span className="text-cyan-300">Glaive & Magicoder</span>
                <span className="text-gray-400">211,000 baris</span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#060913] border border-cyan-500/20 flex justify-between">
                <span className="text-cyan-300">Alpaca General Knowledge</span>
                <span className="text-gray-400">52,200 baris</span>
              </div>
            </div>
            <div className="mt-4 pt-3 border-t border-cyan-500/20 text-[11px] font-mono text-emerald-400 flex items-center gap-1.5">
              <CheckCircle2 size={13} /> Total: 563,200 Instruksi Tervalidasi
            </div>
          </div>

          {/* Kolom Kanan: Live Security Guardrails Audit Table */}
          <div className="bg-[#0d1322]/80 border border-cyan-500/30 rounded-2xl p-5 shadow-xl backdrop-blur-md lg:col-span-2 flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <ShieldCheck size={16} className="text-cyan-400" /> Zero-Trust Security Audit Logs
              </h3>
              <span className="text-xs font-mono text-gray-500">Auto-refresh: 1s</span>
            </div>

            <div className="flex-1 overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead>
                  <tr className="border-b border-cyan-500/20 text-gray-400">
                    <th className="pb-2.5">TIMESTAMP</th>
                    <th className="pb-2.5">EVENT / TASK</th>
                    <th className="pb-2.5">STATUS</th>
                    <th className="pb-2.5">THREAT AUDIT</th>
                    <th className="pb-2.5 text-right">LATENCY</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-cyan-500/10 text-gray-300">
                  {auditLogs.map((log, i) => (
                    <tr key={i} className="hover:bg-cyan-950/20 transition">
                      <td className="py-3 text-cyan-400/80">{log.time}</td>
                      <td className="py-3 font-medium text-white">{log.event}</td>
                      <td className="py-3">
                        <span className="bg-emerald-950/60 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-md text-[10px]">
                          {log.status}
                        </span>
                      </td>
                      <td className="py-3 text-gray-400">{log.threat}</td>
                      <td className="py-3 text-right text-cyan-300">{log.latency}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="mt-auto pt-3 border-t border-cyan-500/20 text-[11px] text-gray-500 flex justify-between items-center">
              <span>Isolated Execution Pod: Sandbox Docker Container Active</span>
              <span className="text-cyan-400">Audit Trail: PostgreSQL Sync Active</span>
            </div>
          </div>

        </div>

      </div>
    </div>
  );
}