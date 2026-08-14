import os
import shutil
import tempfile
import asyncio
import subprocess
from pydantic import BaseModel, Field
from typing import Optional
from google.genai import types
from app.services.gemini_service import get_gemini_client

class RepoAnalysisResponse(BaseModel):
    tech_stack: str = Field(description="The detected tech stack name, exactly matching one of the UI values (e.g. 'React', 'Node.js', 'Laravel', 'HTML/JS', 'Spring Boot', 'Python').")
    build_tool: str = Field(description="The detected build tool name (e.g. 'npm', 'yarn', 'pnpm', 'composer', 'mvn', 'pip', 'None').")
    deployment_method: str = Field(description="The recommended deployment method (e.g. 'Docker', 'Web Root Copy', 'No Deployment').")
    recommended_port: int = Field(description="The default container port/server port (e.g., 3000 for React, 8000 for Laravel, 8080 for Spring Boot/Tomcat).")
    deployment_path: str = Field(description="The suggested directory path on the target server (e.g., /var/www/<project-name>).")
    explanation: str = Field(description="Explanation of what was detected and why these recommendations were made.")

async def analyze_repo_code(
    repo_url: str,
    branch: str = "main",
    username: Optional[str] = None,
    password: Optional[str] = None,
    private_key: Optional[str] = None
) -> RepoAnalysisResponse:
    client = get_gemini_client()
    
    # Create temp directory
    temp_dir = tempfile.mkdtemp(prefix="jenkins-copilot-repo-")
    ssh_key_file = None
    env_vars = os.environ.copy()
    
    try:
        # Setup SSH key if provided
        if private_key:
            fd, ssh_key_file = tempfile.mkstemp(prefix="ssh-key-")
            os.write(fd, private_key.encode('utf-8'))
            os.close(fd)
            try:
                os.chmod(ssh_key_file, 0o600)
            except Exception:
                pass
            env_vars["GIT_SSH_COMMAND"] = f"ssh -i {ssh_key_file} -o StrictHostKeyChecking=no"
            
        # Format HTTP clone URL if username/password is provided
        clone_url = repo_url
        if repo_url.startswith("https://") and (username or password):
            import urllib.parse
            clean_url = repo_url[8:]
            enc_user = urllib.parse.quote(username) if username else ""
            enc_pass = urllib.parse.quote(password) if password else ""
            if enc_user and enc_pass:
                clone_url = f"https://{enc_user}:{enc_pass}@{clean_url}"
            elif enc_pass:
                clone_url = f"https://{enc_pass}@{clean_url}"
                
        # Run Git Clone
        cmd = ["git", "clone", "--depth", "1", "-b", branch, clone_url, temp_dir]
        
        def run_clone(command, env):
            return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
            
        proc = await asyncio.to_thread(run_clone, cmd, env_vars)
        
        if proc.returncode != 0:
            # Fallback to default branch clone
            cmd = ["git", "clone", "--depth", "1", clone_url, temp_dir]
            proc = await asyncio.to_thread(run_clone, cmd, env_vars)
            
        # Collect folder structure
        files_list = []
        if os.path.exists(temp_dir):
            for root, dirs, files in os.walk(temp_dir):
                # Don't recurse deep, just 2 levels
                depth = root[len(temp_dir):].count(os.sep)
                if depth > 1:
                    continue
                for f in files:
                    rel_path = os.path.relpath(os.path.join(root, f), temp_dir)
                    # Ignore git folder
                    if not rel_path.startswith(".git"):
                        files_list.append(rel_path)
                        
        # Read contents of key files if present
        key_files_content = {}
        target_files = ["package.json", "composer.json", "requirements.txt", "pom.xml", "build.gradle", "index.html"]
        
        for tf in target_files:
            file_path = os.path.join(temp_dir, tf)
            if os.path.exists(file_path):
                try:
                    with open(file_path, "r", encoding="utf-8", errors="ignore") as f:
                        # Read first 4KB
                        key_files_content[tf] = f.read(4096)
                except Exception as e:
                    key_files_content[tf] = f"Error reading file: {str(e)}"
                    
        # Construct analysis prompt for Gemini
        files_summary = "\n".join(files_list[:50])
        key_files_summary = ""
        for name, content in key_files_content.items():
            key_files_summary += f"\n--- {name} ---\n{content}\n"
            
        prompt = f"""
You are an expert DevOps Architect and Code Analyzer. 
Analyze the following Git Repository directory structure and configuration files to determine the best CI/CD pipeline settings.

Git Repository URL: {repo_url}
Directory files layout (truncated to top 50 files):
{files_summary}

Important Configuration Files:
{key_files_summary}

Determine and recommend the following:
1. **Tech Stack**: Choose exactly from: "React", "Node.js", "Laravel", "HTML/JS", "Spring Boot", "Python".
2. **Build Tool**: Choose exactly from: "npm", "yarn", "pnpm", "composer", "mvn", "pip", "None".
3. **Deployment Method**: Choose the best fit: "Docker", "Web Root Copy", or "No Deployment" (Prefer "Docker" for modern apps like Node, React, Laravel).
4. **Recommended Port**: Find the port the server listens on. E.g. React/Vite default is 3000/5173, Laravel serves on 8000, Flask/FastAPI on 5000/8000, Spring Boot on 8080. If none, recommend a standard port like 80.
5. **Deployment Path**: Suggest a hosting path under /var/www/ based on the repo name.

Generate a JSON response conforming to the RepoAnalysisResponse schema.
"""

        response = client.models.generate_content(
            model='gemini-flash-lite-latest',
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=RepoAnalysisResponse,
                temperature=0.1
            )
        )
        
        if not response.text:
            raise ValueError("The AI model returned an empty response for repo analysis.")
            
        return RepoAnalysisResponse.model_validate_json(response.text)
        
    finally:
        # Cleanup temp dir and SSH key
        if os.path.exists(temp_dir):
            shutil.rmtree(temp_dir, ignore_errors=True)
        if ssh_key_file and os.path.exists(ssh_key_file):
            try:
                os.remove(ssh_key_file)
            except Exception:
                pass
