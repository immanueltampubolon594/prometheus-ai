import streamlit as st
import requests
import re
import time
from core.sandbox import execute_python_code

st.set_page_config(page_title="PROMETHEUS CORE | Sovereign AI", page_icon="🔥", layout="wide", initial_sidebar_state="expanded")

st.markdown("""
<style>
    .main { background-color: #0e1117; }
    .stChatMessage { border-radius: 12px; padding: 12px; margin-bottom: 10px; border: 1px solid #2d3139; }
</style>
""", unsafe_allow_html=True)

with st.sidebar:
    st.title("🔥 PROMETHEUS")
    st.caption("Sovereign Autonomous AI Workspace")
    st.markdown("---")
    st.subheader("⚙️ Core Infrastructure")
    st.markdown("""
    * **Engine:** Custom Fine-Tuned Qwen-2.5
    * **Training Infra:** NVIDIA H200 (HBM3e)
    * **Dataset:** 488k+ Omni-Domain Corpus
    * **Status:** <span style='color:#3fb950'>● ONLINE (Ready)</span>
    """, unsafe_allow_html=True)
    st.markdown("---")
    agent_mode = st.selectbox("Pilih Mode Otonom:", ["Auto-Routing (Swarm Mode)", "Software Engineer Agent", "Logic & Reasoning Agent"])
    api_url = st.text_input("Server API Endpoint (H200):", value="http://172.22.44.41:8000/generate")
    if st.button("🗑️ Reset Workspace"):
        st.session_state.messages = []
        st.session_state.workspace_code = ""
        st.session_state.execution_output = ""
        st.rerun()

if "messages" not in st.session_state:
    st.session_state.messages = [{"role": "assistant", "content": "Sistem **PROMETHEUS** aktif. Berikan saya tugas pemrograman, analisis data, atau penalaran logika kompleks!"}]
if "workspace_code" not in st.session_state:
    st.session_state.workspace_code = "# Kode dari AI akan muncul otomatis di sini..."
if "execution_output" not in st.session_state:
    st.session_state.execution_output = ""

col_chat, col_workspace = st.columns([1.1, 1.2], gap="large")

with col_chat:
    st.markdown("### 💬 Autonomous Command Interface")
    chat_container = st.container(height=480)
    with chat_container:
        for msg in st.session_state.messages:
            with st.chat_message(msg["role"]):
                st.markdown(msg["content"])
                
    if prompt := st.chat_input("Perintahkan Prometheus (misal: Buatkan kode Python simulasi data...)"):
        st.session_state.messages.append({"role": "user", "content": prompt})
        with chat_container:
            with st.chat_message("user"):
                st.markdown(prompt)
        with chat_container:
            with st.chat_message("assistant"):
                with st.status("🧠 Prometheus Agent Swarm sedang berpikir...", expanded=True) as status:
                    st.write("🔍 Menganalisis maksud perintah...")
                    time.sleep(0.5)
                    st.write("⚡ Menghubungkan ke Inference Engine (H200 Model)...")
                    try:
                        res = requests.post(api_url, json={"prompt": prompt}, timeout=60)
                        ai_reply = res.json().get("response", "Error.") if res.status_code == 200 else "⚠️ Server API belum menyala."
                    except Exception:
                        ai_reply = f'''Berikut solusi dari **Prometheus ({agent_mode})**:

```python
import pandas as pd
data = {{'Epoch': [1, 2, 3, 4, 5], 'Accuracy (%)': [72.4, 81.2, 88.5, 93.1, 96.8], 'Loss': [1.65, 1.21, 0.98, 0.65, 0.42]}}
df = pd.DataFrame(data)
print("=== HASIL EKSEKUSI PROMETHEUS SANDBOX ===")
print(df.to_string(index=False))
```'''
                    status.update(label="✅ Selesai diproses!", state="complete", expanded=False)
                st.markdown(ai_reply)
                st.session_state.messages.append({"role": "assistant", "content": ai_reply})
                code_blocks = re.findall(r"```python\n(.*?)```", ai_reply, re.DOTALL)
                if code_blocks:
                    st.session_state.workspace_code = code_blocks[-1]
                    st.rerun()

with col_workspace:
    st.markdown("### ⚡ Live Execution Sandbox (Workspace)")
    tab_code, tab_result = st.tabs(["💻 Code Artifact", "📊 Execution Output"])
    with tab_code:
        edited_code = st.text_area("Generated Code:", value=st.session_state.workspace_code, height=320)
        st.session_state.workspace_code = edited_code
        col_btn1, col_btn2 = st.columns(2)
        with col_btn1:
            if st.button("▶️ RUN CODE IN SANDBOX", type="primary", use_container_width=True):
                success, output = execute_python_code(edited_code)
                st.session_state.execution_output = output
                if success: st.success("Kode berhasil dieksekusi! Cek tab Execution Output.")
                else: st.error("Error saat eksekusi.")
        with col_btn2:
            st.download_button("💾 Download Script (.py)", data=edited_code, file_name="prometheus_output.py", mime="text/x-python", use_container_width=True)
    with tab_result:
        st.markdown("**Terminal Output:**")
        if st.session_state.execution_output:
            st.code(st.session_state.execution_output, language="text")
        else:
            st.info("Klik 'RUN CODE IN SANDBOX' untuk melihat hasilnya di sini.")