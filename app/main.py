from fastapi import FastAPI, HTTPException, Body
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional
import os
import subprocess
import base64

from app.config import get_config, save_config
from app.services.gemini_service import (
    generate_jenkins_pipeline, analyze_jenkins_failure, 
    refine_jenkins_pipeline, chat_about_failure, generate_docker_config
)
from app.services.jenkins_service import (
    create_jenkins_job, trigger_build, get_build_status, get_build_logs, 
    is_mock_mode, get_jenkins_nodes, get_jenkins_credentials, 
    create_jenkins_credentials, get_jenkins_jobs, get_jenkins_job_script,
    get_last_build_number, is_configured, validate_jenkinsfile,
    delete_jenkins_job, abort_build
)
from app.services.repo_analyzer import analyze_repo_code


app = FastAPI(title="AI DevOps Copilot - Jenkins Pipeline Generator")

# Allow CORS for development/local use
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5000", "http://127.0.0.1:5000", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Models
class ConfigSchema(BaseModel):
    gemini_api_key: str
    jenkins_url: str
    jenkins_user: str
    jenkins_token: str

class RepoAnalysisSchema(BaseModel):
    repo_url: str
    branch: Optional[str] = "main"
    username: Optional[str] = None
    password: Optional[str] = None
    private_key: Optional[str] = None

class PipelineGenerateSchema(BaseModel):
    project_name: str
    repo_url: str
    branch: Optional[str] = "main"
    tech_stack: str
    build_tool: str
    deployment_method: str
    jenkins_agent: str
    publish_registry: Optional[bool] = False
    credentials_id: Optional[str] = None
    deployment_path: Optional[str] = None
    deployment_env: Optional[str] = None
    env_vars: Optional[dict[str, str]] = {}
    security_scans: Optional[list[str]] = []
    webhook_url: Optional[str] = None
    enable_autofix: Optional[bool] = False



class JobCreateSchema(BaseModel):
    job_name: str
    jenkinsfile_content: str

class TriggerBuildSchema(BaseModel):
    job_name: str
    fail_simulation: Optional[bool] = False

class FailureAnalysisSchema(BaseModel):
    console_log: str
    jenkinsfile: str
    deep_fix: Optional[bool] = False

class PipelineRefineSchema(BaseModel):
    current_jenkinsfile: str
    instruction: str

class FailureChatSchema(BaseModel):
    console_log: str
    jenkinsfile: str
    message: str
    chat_history: Optional[list[dict]] = []

class PipelineValidateSchema(BaseModel):
    jenkinsfile_content: str

class CredentialsCreateSchema(BaseModel):
    credentials_id: str
    username: str
    password: str  # Can be username password, SSH Private Key, etc.
    repo_url: str

# API Routes
@app.get("/api/config")
def api_get_config():
    config = get_config()
    obfuscated = {}
    for key, val in config.items():
        if val and key in ("gemini_api_key", "jenkins_token"):
            obfuscated[key] = val[:4] + "..." + val[-4:] if len(val) > 8 else "********"
        else:
            obfuscated[key] = val
    obfuscated["is_mock"] = is_mock_mode()
    obfuscated["is_configured"] = is_configured()
    return obfuscated

@app.post("/api/config")
def api_save_config(config_data: ConfigSchema):
    current_config = get_config()
    updated_data = config_data.model_dump()
    
    for key in ("gemini_api_key", "jenkins_token"):
        if updated_data[key].startswith(current_config.get(key, "")[:4] + "...") or updated_data[key] == "********":
            updated_data[key] = current_config[key]
            
    success = save_config(updated_data)
    if success:
        return {"status": "success", "message": "Configuration saved successfully.", "is_mock": is_mock_mode()}
    raise HTTPException(status_code=500, detail="Failed to save configuration file.")

@app.post("/api/jenkins/analyze-repo")
async def api_analyze_repo(data: RepoAnalysisSchema):
    try:
        res = await analyze_repo_code(
            data.repo_url,
            data.branch or "main",
            username=data.username,
            password=data.password,
            private_key=data.private_key
        )
        return res
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=f"Repository analysis failed: {str(e)}")

@app.post("/api/generate")
async def api_generate_pipeline(project_data: PipelineGenerateSchema):
    try:
        response = await generate_jenkins_pipeline(project_data.model_dump())
        return response
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI Generation Error: {str(e)}")

@app.get("/api/jenkins/nodes")
async def api_get_nodes():
    try:
        nodes = await get_jenkins_nodes()
        return nodes
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch Jenkins nodes: {str(e)}")

@app.get("/api/jenkins/credentials")
async def api_get_credentials():
    try:
        credentials = await get_jenkins_credentials()
        return credentials
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch credentials: {str(e)}")

@app.get("/api/jenkins/jobs")
async def api_get_jobs():
    try:
        jobs = await get_jenkins_jobs()
        return jobs
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to fetch Jenkins jobs: {str(e)}")

@app.get("/api/jenkins/job/{job_name}")
async def api_get_job(job_name: str):
    try:
        res = await get_jenkins_job_script(job_name)
        if isinstance(res, dict) and res.get("status") == "error":
            raise HTTPException(status_code=404, detail=res.get("message"))
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/jenkins/job/{job_name}/last-build")
async def api_get_last_build(job_name: str):
    try:
        build_number = await get_last_build_number(job_name)
        return {"build_number": build_number}
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/jenkins/credentials")
async def api_create_credentials(data: CredentialsCreateSchema):
    try:
        res = await create_jenkins_credentials(
            data.credentials_id,
            data.username,
            data.password,
            data.repo_url
        )
        if res.get("status") == "error":
            raise HTTPException(status_code=400, detail=res.get("message"))
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/jenkins/create-job")
async def api_create_job(data: JobCreateSchema):
    try:
        res = await create_jenkins_job(data.job_name, data.jenkinsfile_content)
        if res.get("status") == "error":
            raise HTTPException(status_code=400, detail=res.get("message"))
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/jenkins/trigger")
async def api_trigger_build(data: TriggerBuildSchema):
    try:
        res = await trigger_build(data.job_name, data.fail_simulation)
        if res.get("status") == "error":
            raise HTTPException(status_code=400, detail=res.get("message"))
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

def sync_container_env(job_name: str):
    try:
        workspace_path = f"/var/lib/jenkins/workspace/{job_name}"
        workspace_filepath = f"{workspace_path}/.env"
        
        deploy_path = get_job_deployment_path(job_name)
        deploy_filepath = f"{deploy_path}/.env" if deploy_path else None
        
        source_env = None
        # 1. Check deploy_filepath if explicitly found in config.xml
        if deploy_filepath:
            cmd = ["wsl", "-u", "root", "cat", deploy_filepath]
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
            if proc.returncode == 0 and proc.stdout.strip():
                source_env = deploy_filepath
                
        # 2. Search /var/www for any folder matching job_name with a .env file
        if not source_env:
            cmd = ["wsl", "-u", "root", "find", "/var/www", "-name", ".env"]
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
            if proc.returncode == 0:
                paths = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
                clean_job = job_name.lower().replace("-dev", "").replace("-job", "")
                for p in paths:
                    p_lower = p.lower()
                    if job_name.lower() in p_lower or clean_job in p_lower:
                        source_env = p
                        break
                        
        # 3. Check workspace path
        if not source_env:
            cmd = ["wsl", "-u", "root", "cat", workspace_filepath]
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
            if proc.returncode == 0 and proc.stdout.strip():
                source_env = workspace_filepath
                
        if not source_env:
            return
            
        cmd = ["wsl", "-u", "root", "docker", "ps", "-a", "--format", "{{.Names}}"]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
        if proc.returncode == 0:
            container_names = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
            clean_job = job_name.lower().replace("-dev", "").replace("-job", "")
            
            for c_name in container_names:
                c_lower = c_name.lower()
                if job_name.lower() in c_lower or clean_job in c_lower:
                    subprocess.run(["wsl", "-u", "root", "docker", "cp", source_env, f"{c_name}:/app/.env"], capture_output=True)
                    subprocess.run(["wsl", "-u", "root", "docker", "cp", source_env, f"{c_name}:/.env"], capture_output=True)
    except Exception as e:
        print(f"Warning: sync_container_env failed: {e}")

@app.get("/api/jenkins/status/{job_name}/{build_number}")
async def api_get_status(job_name: str, build_number: int):
    try:
        res = await get_build_status(job_name, build_number)
        if res.get("status") == "error":
            raise HTTPException(status_code=404, detail=res.get("message"))
            
        if res.get("result") == "SUCCESS" or res.get("building") == False:
            sync_container_env(job_name)
            
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/api/jenkins/logs/{job_name}/{build_number}")
async def api_get_logs(job_name: str, build_number: int):
    try:
        logs, has_more = await get_build_logs(job_name, build_number)
        return {"logs": logs, "has_more": has_more}
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/jenkins/analyze-failure")
async def api_analyze_failure(data: FailureAnalysisSchema):
    try:
        res = await analyze_jenkins_failure(data.console_log, data.jenkinsfile, data.deep_fix or False)
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI Diagnosis Error: {str(e)}")


@app.post("/api/jenkins/analyze-failure/chat")
async def api_failure_chat(data: FailureChatSchema):
    try:
        res = await chat_about_failure(data.console_log, data.jenkinsfile, data.message, data.chat_history)
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI Failure Chat Error: {str(e)}")

@app.post("/api/jenkins/refine")
async def api_refine_pipeline(data: PipelineRefineSchema):
    try:
        res = await refine_jenkins_pipeline(data.current_jenkinsfile, data.instruction)
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI Refinement Error: {str(e)}")

@app.post("/api/jenkins/validate")
async def api_validate_pipeline(data: PipelineValidateSchema):
    try:
        res = await validate_jenkinsfile(data.jenkinsfile_content)
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.delete("/api/jenkins/job/{job_name}")
async def api_delete_job(job_name: str):
    try:
        res = await delete_jenkins_job(job_name)
        if res.get("status") == "error":
            raise HTTPException(status_code=400, detail=res.get("message"))
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/api/jenkins/abort/{job_name}/{build_number}")
async def api_abort_build(job_name: str, build_number: int):
    try:
        res = await abort_build(job_name, build_number)
        if res.get("status") == "error":
            raise HTTPException(status_code=400, detail=res.get("message"))
        return res
    except ValueError as val_err:
        raise HTTPException(status_code=400, detail=str(val_err))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class EnvSaveSchema(BaseModel):
    content: str

import html
import re

def get_job_deployment_path(job_name: str) -> Optional[str]:
    try:
        config_path = f"/var/lib/jenkins/jobs/{job_name}/config.xml"
        cmd = ["wsl", "-u", "root", "cat", config_path]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
        if proc.returncode != 0:
            return None
        match = re.search(r"<script>(.*?)</script>", proc.stdout, re.DOTALL)
        if not match:
            return None
        script = html.unescape(match.group(1))
        
        # Match mkdir -p path
        path_match = re.search(r'mkdir\s+-p\s+([^\s\'&"]+)', script)
        if path_match:
            return path_match.group(1).strip()
            
        # Match dir('...')
        dir_match = re.search(r'dir\s*\(\s*["\']([^"\']+)["\']\s*\)', script)
        if dir_match:
            return dir_match.group(1).strip()
    except Exception:
        pass
    return None

@app.get("/api/jenkins/env/{job_name}")
async def api_get_env(job_name: str):
    try:
        workspace_path = f"/var/lib/jenkins/workspace/{job_name}"
        default_filepath = f"{workspace_path}/.env"
        
        # Check if we can get a custom deployment path
        filepath = default_filepath
        deploy_path = get_job_deployment_path(job_name)
        if deploy_path:
            filepath = f"{deploy_path}/.env"
            
        # Try to read the file inside WSL (root user)
        cmd = ["wsl", "-u", "root", "cat", filepath]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
        
        content = ""
        if proc.returncode == 0:
            content = proc.stdout
        elif deploy_path:
            # Fall back to workspace if not found in deployment path
            cmd = ["wsl", "-u", "root", "cat", default_filepath]
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
            if proc.returncode == 0:
                content = proc.stdout
                filepath = default_filepath
                
        return {"content": content, "filepath": filepath}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to read remote environment: {str(e)}")

@app.post("/api/jenkins/env/{job_name}")
async def api_save_env(job_name: str, data: EnvSaveSchema):
    try:
        workspace_path = f"/var/lib/jenkins/workspace/{job_name}"
        workspace_filepath = f"{workspace_path}/.env"
        
        # 1. Write to Jenkins workspace path
        subprocess.run(["wsl", "-u", "root", "mkdir", "-p", workspace_path], capture_output=True)
        subprocess.run(["wsl", "-u", "root", "chown", "jenkins:jenkins", workspace_path], capture_output=True)
        
        content_b64 = base64.b64encode(data.content.encode('utf-8')).decode('utf-8')
        cmd = ["wsl", "-u", "root", "bash", "-c", f"echo '{content_b64}' | base64 -d > {workspace_filepath}"]
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
        
        if proc.returncode != 0:
            raise HTTPException(status_code=500, detail=f"Failed to write .env in workspace: {proc.stderr}")
            
        subprocess.run(["wsl", "-u", "root", "chown", "jenkins:jenkins", workspace_filepath], capture_output=True)
        subprocess.run(["wsl", "-u", "root", "chmod", "644", workspace_filepath], capture_output=True)
        
        # 2. Extract deployment path and write to it if it exists
        deploy_path = get_job_deployment_path(job_name)
        active_filepath = workspace_filepath
        
        if deploy_path:
            deploy_filepath = f"{deploy_path}/.env"
            # Ensure deployment folder exists
            subprocess.run(["wsl", "-u", "root", "mkdir", "-p", deploy_path], capture_output=True)
            subprocess.run(["wsl", "-u", "root", "chown", "jenkins:jenkins", deploy_path], capture_output=True)
            
            # Write to deployment path
            cmd = ["wsl", "-u", "root", "bash", "-c", f"echo '{content_b64}' | base64 -d > {deploy_filepath}"]
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
            if proc.returncode == 0:
                subprocess.run(["wsl", "-u", "root", "chown", "jenkins:jenkins", deploy_filepath], capture_output=True)
                subprocess.run(["wsl", "-u", "root", "chmod", "644", deploy_filepath], capture_output=True)
        # 3. Direct Docker Container Injection: Copy .env into any active/running container matching job_name
        try:
            cmd = ["wsl", "-u", "root", "docker", "ps", "-a", "--format", "{{.Names}}"]
            proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="ignore")
            if proc.returncode == 0:
                container_names = [line.strip() for line in proc.stdout.splitlines() if line.strip()]
                clean_job = job_name.lower().replace("-dev", "").replace("-job", "")
                
                for c_name in container_names:
                    c_lower = c_name.lower()
                    if job_name.lower() in c_lower or clean_job in c_lower:
                        # Copy to /app/.env inside container
                        subprocess.run(["wsl", "-u", "root", "docker", "cp", workspace_filepath, f"{c_name}:/app/.env"], capture_output=True)
                        # Copy to /.env inside container (in case WORKDIR is root)
                        subprocess.run(["wsl", "-u", "root", "docker", "cp", workspace_filepath, f"{c_name}:/.env"], capture_output=True)
        except Exception as cp_err:
            print(f"Warning: Docker container injection failed: {cp_err}")
                
        return {"status": "success", "filepath": active_filepath}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to write remote environment: {str(e)}")


class DockerGenerateSchema(BaseModel):
    tech_stack: str
    build_tool: Optional[str] = ""  # Optional — AI infers from tech_stack if not provided
    start_command: Optional[str] = ""
    env_vars: Optional[dict[str, str]] = {}
    runtime_version: Optional[str] = "latest"
    port: Optional[int] = 80
    files_requested: Optional[list[str]] = ["Dockerfile", "docker-compose.yml", ".dockerignore"]
    deployment_env: Optional[str] = "prod"  # dev | qa | prod — determines Dockerfile strategy

class DockerFilePayload(BaseModel):
    filepath: str
    content: str

class DockerSaveSchema(BaseModel):
    files: list[DockerFilePayload]


@app.post("/api/generate-docker")
async def api_generate_docker(data: DockerGenerateSchema):
    try:
        res = await generate_docker_config(
            tech_stack=data.tech_stack,
            build_tool=data.build_tool,
            start_command=data.start_command,
            env_vars=data.env_vars,
            runtime_version=data.runtime_version,
            port=data.port,
            deployment_env=data.deployment_env or "prod"
        )
        return res
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"AI Dockerization Error: {str(e)}")


# Allowed Docker-related filenames to prevent path traversal
ALLOWED_DOCKER_FILES = {"Dockerfile", "docker-compose.yml", ".dockerignore", "nginx.conf", ".env.example"}

@app.post("/api/save-docker")
async def api_save_docker(data: DockerSaveSchema):
    try:
        repo_root = os.path.realpath(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
        saved_files = []
        for file in data.files:
            # Security: only allow whitelisted filenames, no path separators
            filename = os.path.basename(file.filepath)
            if filename not in ALLOWED_DOCKER_FILES:
                raise HTTPException(
                    status_code=400,
                    detail=f"File '{file.filepath}' is not an allowed Docker configuration file."
                )
            target_path = os.path.realpath(os.path.join(repo_root, filename))
            # Double-check path stays within project root
            if not target_path.startswith(repo_root):
                raise HTTPException(status_code=400, detail=f"Invalid file path: '{file.filepath}'")
            with open(target_path, "w", encoding="utf-8") as f:
                f.write(file.content)
            saved_files.append(filename)
        return {"status": "success", "saved_files": saved_files}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to save Docker files: {str(e)}")


# Mount static files
static_dir = os.path.join(os.path.dirname(__file__), "static")
if os.path.exists(static_dir):
    app.mount("/static", StaticFiles(directory=static_dir), name="static")

@app.get("/")
def read_root():
    index_path = os.path.join(static_dir, "index.html")
    if os.path.exists(index_path):
        return FileResponse(index_path)
    return {"message": "AI DevOps Copilot Backend running. Static files directory not found."}
