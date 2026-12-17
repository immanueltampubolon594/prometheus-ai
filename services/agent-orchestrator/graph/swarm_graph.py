import os
import re
import httpx
from typing import TypedDict, List
from langgraph.graph import StateGraph, END
from tools.code_sandbox import SecureCodeSandbox

H200_URL = os.getenv("H200_ENDPOINT", "http://172.22.44.41:8001")

class SwarmState(TypedDict):
    task: str
    code: str
    sandbox_output: str
    is_success: bool
    iterations: int
    logs: List[str]

# Fungsi komunikasi ke H200 Inference Server
def call_h200_llm(prompt: str, system_prompt: str) -> str:
    try:
        resp = httpx.post(f"{H200_URL}/v1/generate", json={"prompt": prompt, "system_prompt": system_prompt}, timeout=120.0)
        return resp.json().get("response", "No response from H200")
    except Exception as e:
        return f"# Critical Failure: {str(e)}"

# Node 1: Agent Coder yang mampu melakukan self-correction
def coder_node(state: SwarmState) -> SwarmState:
    iteration = state.get("iterations", 0) + 1
    logs = state.get("logs", [])
    
    if iteration == 1:
        logs.append(f"[{iteration}] 🤖 Coder Agent: Initializing code generation...")
        prompt = f"Tugas: {state['task']}\nBuat kode Python yang modular, efisien, dan memiliki error handling."
    else:
        logs.append(f"[{iteration}] 🛠️ Coder Agent: Refactoring due to error: {state['sandbox_output'][:50]}...")
        prompt = f"Kode sebelumnya error. Perbaiki! Error: {state['sandbox_output']}\nKode lama: {state['code']}"
        
    response = call_h200_llm(prompt, "You are an expert Senior Staff Software Engineer.")
    code_match = re.findall(r"```python\n(.*?)```", response, re.DOTALL)
    code = code_match[-1] if code_match else response
    
    return {**state, "code": code, "iterations": iteration, "logs": logs}

# Node 2: QA & Sandbox Agent
def qa_agent_node(state: SwarmState) -> SwarmState:
    state["logs"].append("⚡ QA Agent: Running code through secure sandbox...")
    result = SecureCodeSandbox.run_python(state["code"])
    return {**state, "sandbox_output": result["output"], "is_success": result["success"]}

# Define Graph (The Swarm Logic)
def build_swarm():
    builder = StateGraph(SwarmState)
    builder.add_node("coder", coder_node)
    builder.add_node("qa", qa_agent_node)
    builder.set_entry_point("coder")
    builder.add_edge("coder", "qa")
    
    def router(state):
        return END if state["is_success"] or state["iterations"] >= 3 else "coder"
        
    builder.add_conditional_edges("qa", router)
    return builder.compile()