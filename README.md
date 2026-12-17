<div align="center">

# Prometheus

**A developer copilot powered by a self fine-tuned 7B LLM that tests its own code before handing it over.**

It designs systems, writes code that is verified by tests, builds API integrations that fix their own errors until every test passes, and answers questions from uploaded documents.

![Python](https://img.shields.io/badge/Python-3.11-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js-frontend-000000?logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Qwen2.5-Coder](https://img.shields.io/badge/Base_model-Qwen2.5--Coder--7B-7C3AED)
![LoRA](https://img.shields.io/badge/Fine--tuning-QLoRA-EA580C)
![Qdrant](https://img.shields.io/badge/Vector_DB-Qdrant-DC244C)

</div>

---

## Why Prometheus

Most AI coding assistants return code that *looks* right. Developers still have to run it, find the bugs, and read the API docs themselves.

Prometheus closes that gap:

- **Code is tested before you see it.** A separate tester writes the acceptance tests first. The 7B model writes the code without ever seeing those tests, so it cannot "write to the test".
- **Integrations heal themselves.** Give it API documentation and it writes a client, runs it against the API, reads the errors, looks up the relevant section of the docs, and fixes the code, round after round, until all tests pass.
- **Answers come from your documents.** Upload a PDF (an API spec, an internal guide) and questions are answered from its actual sections, not from the model's memory.
- **The model is my own.** The core model is Qwen2.5-Coder-7B-Instruct, fine-tuned with QLoRA on ~488k examples and served on a self-hosted GPU server.

## Architecture

![Prometheus architecture](docs/architecture.png)

## Features

### 1. Command Hub
A chat interface for software questions: system design, debugging, explanations. When a user asks for code, the request is routed to **Verified Code**, and the answer comes back with a test badge such as **✓ Tested 9/9**. When a question matches an uploaded document, the relevant sections are retrieved automatically and used to ground the answer.

![Command Hub](docs/screenshots/command-hub.png)
![Verified Code](docs/screenshots/verified-code.png)

### 2. Autonomous Integration Agent
Pick a scenario (for example, the BND Open Banking API), optionally add an extra instruction such as *"also add webhook signature verification"*, and the agent:

1. Retrieves the relevant sections of the API documentation (authentication, request signing, error codes).
2. Writes the integration client with the fine-tuned 7B model.
3. Runs the acceptance tests in a sandbox against a mock API, using real HTTP calls.
4. On failure, diagnoses the error, looks up the matching part of the docs, and rewrites the code.
5. Keeps the best version so far (no regressions), detects repeated errors, and escalates when stuck.
6. Saves the passing client to the Code Workspace, ready to run.

![Integration Agent](docs/screenshots/integration-agent.png)

### 3. Code Workspace & Sandbox
An editor where generated files live. **Run Code** executes them in an isolated process with time limits. For agent-generated clients, it runs a structured demo against the mock API and reports each step as passed or failed, with the full request and response available.

![Code Workspace](docs/screenshots/code-workspace.png)

### 4. Documents (RAG)
Upload PDFs. They are split by numbered section, embedded with `multilingual-e5-small`, and stored in a local Qdrant collection. A retrieval tester shows which sections match a query and their similarity scores.

## Results

Measured on the built-in demo scenarios:

| Task | Result |
|---|---|
| BND Open Banking client (OAuth token, HMAC request signing, idempotent transfer, error handling) | **4/4 tests passed**, consistently across repeated runs |
| BND client with extra instruction: webhook signature verification | **5/5 demo steps passed** (genuine webhook accepted, forged webhook rejected) |
| KirimCepat Logistics client (signed requests, rate lookup, shipment, tracking) | **5/5 tests passed** within 6 attempts |
| Verified Code: webhook signature verification function | **✓ 9/9 tests passed** |
| Document retrieval on relevant queries | similarity scores of **0.85–0.89** for the correct section |

## Model

| | |
|---|---|
| Base model | `Qwen/Qwen2.5-Coder-7B-Instruct` |
| Method | QLoRA (LoRA adapter on a 4-bit quantized base) |
| Training data | ~488k examples merged from public Hugging Face datasets: **Magicoder + Glaive** (coding), **OpenOrca** (step-by-step reasoning), **Alpaca** (general knowledge) |
| Hardware | NVIDIA H200 GPU |
| Purpose of the mix | Keep the base model's coding strength while improving step-by-step reasoning for system design and error analysis |

The base model is already strong at code. The fine-tuning adds structured reasoning and explanation, which the architecture and debugging features rely on.

## How the testing stays honest

A model that writes both the code and the tests can simply write tests it knows it will pass. Prometheus separates the two roles:

| Role | Sees the code? | Sees the tests? |
|---|---|---|
| Tester (writes signature + acceptance tests) | No | Yes |
| Fine-tuned 7B (writes the code) | Yes | No, only the error messages when a test fails |

Tests are locked once written. The 7B model can only pass by actually fixing its code.

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | Next.js, TypeScript, Tailwind CSS |
| Backend | FastAPI (Python), streaming NDJSON events |
| Model | Qwen2.5-Coder-7B-Instruct + LoRA adapter, self-hosted inference |
| Retrieval | Qdrant (local), `intfloat/multilingual-e5-small` embeddings, section-based chunking |
| Execution | Sandboxed subprocess in a temporary directory with time limits |
| Test targets | Mock BND Open Banking API and mock KirimCepat Logistics API (FastAPI) |

## Project structure

```
prometheus_ai/
├── apps/
│   └── web-console/                 # Next.js frontend
│       └── src/app/
│           ├── page.tsx             # Command Hub
│           ├── agent/               # Integration Agent
│           ├── code/                # Code Workspace
│           └── rag/                 # Documents
├── services/
│   ├── api-gateway/                 # FastAPI backend
│   │   └── app/api/v1/
│   │       ├── chat.py              # Chat
│   │       ├── verify.py            # Verified Code
│   │       ├── agent.py             # Integration Agent + scenarios
│   │       ├── sandbox.py           # Code execution
│   │       ├── rag.py               # Document ingestion, retrieval, routing
│   │       ├── bnd_mock.py          # Mock BND Open Banking API
│   │       └── kirimcepat_mock.py   # Mock KirimCepat Logistics API
│   ├── h200-inference-engine/       # Data merging, QLoRA training, serving
│   ├── rag-ingestion-pipeline/      # PDF parsing and chunking experiments
│   └── agent-orchestrator/          # Early multi-agent prototype
├── infrastructure/                  # Docker Compose, Nginx, monitoring config
└── docs/                            # Architecture diagram and screenshots
```

## Running locally

**Requirements:** Python 3.11, Node.js 18+, and access to an inference server running the fine-tuned model.

**1. Backend**
```bash
cd services/api-gateway
python -m venv .venv
.venv\Scripts\activate            # Windows  (macOS/Linux: source .venv/bin/activate)
pip install -r requirements.txt
cp ../../.env.example .env        # then fill in the values
uvicorn app.main:app --reload --port 8000
```
API docs are available at `http://localhost:8000/docs`.

**2. Frontend**
```bash
cd apps/web-console
npm install
npm run dev
```
Open `http://localhost:3000`.

**3. Documents**
Upload the scenario documentation PDFs on the **Documents** page before running the Integration Agent. Scenarios whose document has not been uploaded are shown as unavailable.

> **Note:** The fine-tuned model runs on a GPU server inside a private campus network, so the live demo is not publicly reachable. The adapter is published on Hugging Face and can be served on any compatible GPU.

## Limitations and next steps

Being clear about what does not work yet:

- **Retrieval is purely semantic.** It can rank a section from the wrong document first when two documents use similar wording. Next step: **hybrid search** (BM25 keyword matching + vectors) and filtering by the selected document.
- **The demo APIs are mocks.** They implement realistic rules (HMAC signatures, timestamps, idempotency keys, rate limits) but are not real bank or logistics systems.
- **The tester role uses a larger external model.** Next step: run the tester on self-hosted infrastructure as well, so no code leaves the server.
- **Inference depends on a single GPU server.** Next step: a quantized build of the model that runs on a local machine.
- **CI is set to manual** until the test suite is updated for the current endpoints.

## Author

**Immanuel Tampubolon** · D3 Computer Technology, Institut Teknologi Del, Indonesia

- GitHub: [@immanueltampubolon594](https://github.com/immanueltampubolon594)
- Portfolio: [portfolio-gamma-blush-68.vercel.app](https://portfolio-gamma-blush-68.vercel.app)
- LinkedIn: [Immanuel Tampubolon](https://www.linkedin.com/in/immanuel-tampubolon-4a950840b)
