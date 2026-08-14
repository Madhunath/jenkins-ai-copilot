# 🚀 AI DevOps Copilot — Jenkins Pipeline Studio & Live AI Assistant

An intelligent, full-stack AI DevOps platform for generating, refining, deploying, and troubleshooting Jenkins Pipelines, Docker containers, and environment configurations in real-time using Google Gemini.

---

## 🌟 Key Features

### ⚡ 1. Smart Pipeline Generator & Editor
- **Multi-Stack Support**: Tailored pipeline generation for React, Next.js, Node.js, Express, Vue, Laravel/PHP, Python, Go, and static sites.
- **Dynamic Node Agent Detection**: Automatically queries online Jenkins execution nodes (`built-in`, `linux-agent`, etc.) from your active Jenkins server.
- **Direct Pipeline Creation**: Create or update Jenkins jobs directly from your editor with 1 click without overwriting custom script modifications.
- **Dual Creation Workflow**: Use **`Create / Update Pipeline Directly`** to preserve manual script edits, or use **`Next (Docker Config)`** to step through the Dockerization wizard.

### 🐳 2. Zero-Config Dockerization & Automatic `.env` Injection
- **Deterministic Dev Docker Generation**: Automatically creates optimal `Dockerfile`, `docker-compose.yml`, and `.dockerignore` templates for your stack.
- **Automatic `.env` Container Injection**: Uploading or saving an `.env` file automatically injects it directly into `/app/.env` inside live running Docker containers via `docker cp`.
- **Dual-Path Persistence**: `.env` configurations are saved to both the Jenkins workspace (`/var/lib/jenkins/workspace/<job_name>/.env`) and host deployment directories (`/var/www/<job_name>/.../.env`).

### 🤖 3. Live AI DevOps Assistant & Copilot Chat
- **Available on Success & Failure**: Accessible directly on the Build Monitor page (`#tab-monitor`) for both `SUCCESS` and `FAILED` pipeline builds.
- **Interactive Refinement**: Ask questions about your pipeline execution, request performance optimizations, or instruct the AI to add new stages (e.g. DAST, SAST, Slack alerts).
- **1-Click Script Auto-Update**: When the AI Copilot proposes pipeline script improvements, apply them directly to your active editor with 1 click.
- **Root Cause Failure Analysis**: Extracts console logs on build failure, pinpoints the failing stage, isolates the error line, and provides automated fix recommendations.

### 🛡️ 4. Security Audit & Automated Fixes
- **Static Analysis**: Identifies security vulnerabilities, hardcoded secrets, unsafe root permissions, and missing sanitization steps.
- **Automated Fix Generation**: Proposes secure replacements with inline diff preview.

---

## 🛠️ Architecture & Tech Stack

- **Backend**: Python 3.9+ (FastAPI + Uvicorn)
- **AI Integration**: Official Google Gemini SDK (`google-genai` / `gemini-flash-lite-latest`)
- **Containerization & Runner**: WSL2 (Ubuntu), Docker Engine, Jenkins REST API (`httpx`)
- **Frontend**: Glassmorphism Responsive SPA (Vanilla JavaScript ES6, HSL Theme CSS System, Lucide Icons, Prism.js Groovy Syntax Highlighter)

---

## 📁 Repository Structure

```
.
├── app/
│   ├── main.py                 # FastAPI router, REST endpoints & Docker/WSL handlers
│   ├── config.py               # Settings manager (Environment & config.json persistence)
│   ├── services/
│   │   ├── gemini_service.py   # Gemini AI prompts, structured JSON schemas & templates
│   │   └── jenkins_service.py  # Jenkins REST API connector & Mock mode simulator
│   └── static/
│       ├── index.html          # Semantic Single Page Application layout
│       ├── css/
│       │   └── style.css       # Custom glassmorphism UI & responsive styles
│       └── js/
│           └── app.js          # Wizard logic, live log polling & AI chat state
├── config.json                 # Persisted local credentials (auto-generated)
├── Dockerfile                  # Application deployment Dockerfile
├── requirements.txt            # Python dependencies
├── run.py                      # Application launcher script
├── .env.example                # Environment variables template
└── README.md                   # Documentation
```

---

## 🚀 Quick Setup & Installation

### 1. Clone Repository & Install Dependencies
```bash
git clone https://github.com/your-username/jenkins-ai-copilot.git
cd jenkins-ai-copilot

# Create virtual environment (optional)
python -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate

# Install requirements
pip install -r requirements.txt
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your keys:
```bash
cp .env.example .env
```

Edit `.env`:
```env
# Required for AI generation & copilot chat
GEMINI_API_KEY=your_gemini_api_key_here

# Optional: Jenkins Server Credentials (Leave empty for Zero-Config Mock Mode)
JENKINS_URL=http://localhost:8080
JENKINS_USER=admin
JENKINS_TOKEN=your_jenkins_api_token
```

### 3. Run the Server
```bash
python run.py
```
Open your browser and navigate to:
👉 **[http://localhost:5000](http://localhost:5000)**

---

## 💻 WSL & Linux Permission Setup (Recommended)

If you are running Jenkins and Docker inside WSL2 / Linux, ensure proper workspace permissions:
```bash
sudo mkdir -p /var/www /var/lib/jenkins/workspace
sudo chown -R jenkins:jenkins /var/www /var/lib/jenkins/workspace
sudo chmod -R 777 /var/www
```

---

## 📄 License
Licensed under the [MIT License](LICENSE).
