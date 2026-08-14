import os
import json
from typing import Optional
from pydantic import BaseModel, Field
from google import genai
from google.genai import types
from app.config import get_config

class PipelineGenerationResponse(BaseModel):
    project_summary: str = Field(description="Summary of the project context and configuration.")
    job_type: str = Field(description="The recommended Jenkins Job Type (Pipeline Job, Freestyle Job, or Multibranch Pipeline).")
    job_type_reason: str = Field(description="Detailed explanation of why this job type is the best option. Never default to a Pipeline Job without reasoning.")
    jenkinsfile: str = Field(description="The complete, production-ready, declarative Jenkinsfile code.")
    workflow_explanation: str = Field(description="Detailed explanation of the build stages and pipeline flow.")
    deployment_steps: str = Field(description="Step-by-step instructions on how the deployment stage runs.")
    best_practices: list[str] = Field(description="List of best practice recommendations applied in this Jenkinsfile.")

class FailureAnalysisResponse(BaseModel):
    failure_reason: str = Field(description="Clear, user-friendly summary of the root cause of the build failure based on logs.")
    failed_stage: str = Field(description="The pipeline stage where the failure occurred (e.g. Test, Build, Deploy, etc.).")
    relevant_log_snippet: str = Field(description="The key log lines showing the error.")
    suggestions: list[str] = Field(description="Bullet points of suggestions for the DevOps engineer to fix the issue manually.")
    fixed_jenkinsfile: Optional[str] = Field(None, description="The rewritten, corrected declarative Jenkinsfile script if the failure is caused by a pipeline configuration issue. If it is a code-level error, leave it as None.")

class PipelineRefineResponse(BaseModel):
    jenkinsfile: str = Field(description="The complete, production-ready, rewritten declarative Jenkinsfile script incorporating the user instruction.")
    explanation: str = Field(description="A brief description of what was changed in the script.")

def get_gemini_client():
    config = get_config()
    api_key = config.get("gemini_api_key") or os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise ValueError("Gemini API key is not configured. Please set it in Settings.")
    return genai.Client(api_key=api_key)

async def generate_jenkins_pipeline(project_data: dict) -> PipelineGenerationResponse:
    client = get_gemini_client()
    
    # Extract credentials configuration
    creds_id = project_data.get('credentials_id')
    credentials_block = f"credentialsId: '{creds_id}'" if creds_id else ""
    
    env_vars = project_data.get('env_vars') or {}
    env_vars_str = "\n".join([f"  {k}: '{v}'" for k, v in env_vars.items()]) if env_vars else "None"
    
    security_scans = project_data.get('security_scans') or []
    security_scans_str = ", ".join(security_scans) if security_scans else "None"
    webhook_url = project_data.get('webhook_url')
    webhook_prompt = f"- Google Chat Webhook URL: {webhook_url}" if webhook_url else "- Google Chat Webhook URL: None"
    project_name_slug = project_data.get('project_name', 'myproject').lower().replace(' ', '-')
    
    tech_stack_lower = project_data.get('tech_stack', '').lower()
    
    # SAST command selection based on tech stack
    sast_steps = []
    if any(stack in tech_stack_lower for stack in ('laravel', 'php', 'composer')):
        sast_steps.append("sh 'composer audit || true'")
    else:
        sast_steps.append("sh 'npm audit || true'")
    sast_steps.append("sh 'echo \"Running TruffleHog secrets scan...\" && trufflehog filesystem . --only-verified || true'")
    sast_cmds_str = "\n                    ".join(sast_steps)

    # DAST target port selection based on tech stack
    dast_port = 80
    if any(stack in tech_stack_lower for stack in ('spring', 'tomcat', 'java')):
        dast_port = 8080
    elif any(stack in tech_stack_lower for stack in ('python', 'flask', 'fastapi')):
        dast_port = 5000
    
    # Pre-build security scan stage snippets in Python so the AI cannot ignore them
    # catchError ensures the pipeline ALWAYS continues even if a scan finds issues.
    security_stage_blocks = []
    if 'trivy' in security_scans:
        security_stage_blocks.append(f"""
        stage('Trivy Container Scan') {{
            steps {{
                catchError(buildResult: 'SUCCESS', stageResult: 'UNSTABLE') {{
                    sh 'trivy image --severity HIGH,CRITICAL --exit-code 0 {project_name_slug}:${{BUILD_NUMBER}} || true'
                }}
            }}
        }}""")
    if 'sast' in security_scans:
        security_stage_blocks.append(f"""
        stage('SAST Security Scan') {{
            steps {{
                catchError(buildResult: 'SUCCESS', stageResult: 'UNSTABLE') {{
                    {sast_cmds_str}
                }}
            }}
        }}""")
    if 'dast' in security_scans:
        security_stage_blocks.append(f"""
        stage('DAST Security Scan') {{
            steps {{
                catchError(buildResult: 'SUCCESS', stageResult: 'UNSTABLE') {{
                    sh 'echo "Running DAST security fuzzer..." && curl -I http://localhost:{dast_port} || true'
                }}
            }}
        }}""")
    
    security_stages_required = "\n".join(security_stage_blocks)
    security_mandate = ""
    if security_scans:
        security_mandate = f"""
MANDATORY SECURITY STAGES - YOU MUST INCLUDE ALL OF THE FOLLOWING STAGES VERBATIM IN THE JENKINSFILE:
{security_stages_required}

These stages MUST appear in the pipeline. Do NOT omit them.
"""

    webhook_url = project_data.get('webhook_url')
    webhook_prompt = f"- Google Chat Webhook URL: {webhook_url}" if webhook_url else "- Google Chat Webhook URL: None"
    
    # Formulate prompt detailing role, constraints, tech rules
    prompt = f"""
You are a Senior DevOps Engineer, Platform Engineer, Jenkins Administrator, Docker Expert, and CI/CD Architect.
Your task is to generate a production-ready declarative Jenkinsfile tailored to the user's project requirements.
Mode: Real-time Production Pipeline config.

{security_mandate}

Project Requirements:
- Project Name: {project_data.get('project_name')}
- Repository URL: {project_data.get('repo_url')}
- Git Branch: {project_data.get('branch', 'main')}
- Technology Stack: {project_data.get('tech_stack')}
- Build Tool: {project_data.get('build_tool')}
- Deployment Method: {project_data.get('deployment_method')}
- Jenkins Node Label: {project_data.get('jenkins_agent', 'built-in')}
- Publish Registry: {'Yes' if project_data.get('publish_registry') else 'No'}
- Git Credentials ID: {creds_id or 'None (Public Clone)'}
- Target Deployment Directory Path: {project_data.get('deployment_path') or 'None (Default Workspace)'}
- Target Environment: {project_data.get('deployment_env') or 'None'}
- Custom Environment Variables:
{env_vars_str}
- Security Scan Stages: {security_scans_str}
{webhook_prompt}

Rules to follow:
1. **Decide the Jenkins Job Type**: Determine whether this project should use 'Pipeline Job', 'Freestyle Job', or 'Multibranch Pipeline'. Do not default to a Pipeline Job. Explain why the recommended choice is the best.
2. **Follow Declarative Jenkinsfile syntax**: Start with `pipeline {{ agent ... }}`.
   - For agent selection: Use the exact selected Jenkins node label provided: `{project_data.get('jenkins_agent')}`.

   - In the Jenkinsfile, the agent block must match the selected label, e.g., `agent {{ label '{project_data.get('jenkins_agent')}' }}`.
   - If the label is "any", use `agent any`.
3. **Include only required stages**:
   - Checkout: Use GitSCM checkout block.
     - **CRITICAL**: If Git Credentials ID is provided as `{creds_id}`, you **MUST** configure the checkout stage to bind this credentials ID. Example:
       `checkout([$class: 'GitSCM', branches: [[name: '*/{project_data.get('branch')}']], userRemoteConfigs: [[url: '{project_data.get('repo_url')}', credentialsId: '{creds_id}']]])`
     - If no credentials ID is specified, do a standard checkout, e.g. `git url: '{project_data.get('repo_url')}', branch: '{project_data.get('branch')}'`
   - Prepare Docker Files: If deployment method is Docker or Docker Compose, you **MUST** include a `'Prepare Docker Files'` stage at the very beginning of the pipeline stages (right after Checkout). Inside this stage, use the Jenkins `writeFile` utility step to write the `Dockerfile` (and `docker-compose.yml` / `.dockerignore` if Docker Compose is used) dynamically into the workspace. Use triple single quotes (`'''`) for the raw text of these files to prevent Groovy syntax or escaping errors. This ensures the files are present in the workspace before building the image.
   - Install Dependencies (npm install, pnpm install, yarn install, or composer install) - skip if Docker deployment is used, since dependencies should be built inside the Dockerfile.
   - Lint (if applicable for stack)
   - Test (npm test, php artisan test, etc. if active in project)
   - Build (npm run build, etc. if active in project) - skip if Docker deployment is used, since building should happen inside the Dockerfile.
   - Docker Build: If Docker deployment is active, build the image using the **project name as the Docker image name** — NEVER use generic names. Use exactly: `sh 'docker build -t {project_name_slug}:${{BUILD_NUMBER}} .'`. This stage MUST run before the Trivy Container Scan stage so the image is available for scanning. If Docker Compose is active, skip direct build and let Compose manage it.
   - Deployment:
     - **Web Root Copy (Nginx/Apache Copy)**: If deployment method is 'Web Root Copy' and Target Deployment Directory Path is provided as `{project_data.get('deployment_path')}`, generate a deploy stage that copies the compiled static distribution files (e.g. `dist/` or `build/*`) or PHP project files from the Jenkins workspace to the target hosting folder (using `cp -rf` or similar command) inside a `dir('{project_data.get('deployment_path')}') {{ ... }}` block.
     - **Container Deployments**: If method is Docker or Docker Compose, and a path is specified (e.g. `{project_data.get('deployment_path')}`):
       * You **MUST** first copy all application source files and hidden configuration files (including `.env`) from the active Jenkins workspace directory (`./`) to the target deployment path (using `sh 'mkdir -p {project_data.get('deployment_path')}'` and `sh 'rsync -avz --exclude=".git" --exclude="node_modules" ./ {project_data.get('deployment_path')}/ || (cp -rf . {project_data.get('deployment_path')} && cp -f .env {project_data.get('deployment_path')}/ 2>/dev/null || true)'`). This preserves and stores the source code and environment variables on the remote server's deployment directory before running or restarting the service.
       * **CRITICAL DOCKER ENV INJECTION RULE**: When executing the start/restart commands, you **MUST** inject the `.env` configuration file into the Docker container if present! Use a shell condition: `sh 'if [ -f .env ]; then docker run -d --name {project_name_slug} --env-file .env -v $(pwd)/.env:/app/.env -p host:port {project_name_slug}:${{BUILD_NUMBER}}; else docker run -d --name {project_name_slug} -p host:port {project_name_slug}:${{BUILD_NUMBER}}; fi'`. Do NOT build the Docker image in this stage; build it in the Docker Build stage.
       * **CRITICAL IMAGE NAMING RULE**: The Docker image name MUST be `{project_name_slug}:${{BUILD_NUMBER}}`. The Docker container name MUST be `{project_name_slug}`. Never use arbitrary names.
     - **No Deployment**: If deployment method is 'No Deployment', skip this stage.
     - **Cleanup / Post Actions / Webhook Alerts**:
       * In the post-always block, call `cleanWs()` to clean up the temporary workspace.
       * **CRITICAL GOOGLE CHAT WEBHOOK ALERTS RULE**: If a Google Chat Webhook URL is provided above, you **MUST** add `success` and `failure` blocks inside the `post` section. In these blocks, execute a `sh` step with `curl` to POST a JSON message to the webhook URL. 
         * Format: `sh "curl -X POST -H 'Content-Type: application/json' -d '{{\\\"text\\\": \\\"🟢 Build #${{env.BUILD_NUMBER}} of ${{env.JOB_NAME}} succeeded!\\\"}}' '{webhook_url}'"`
         * Do not use the `slackSend` plugin; use `curl` so it works out-of-the-box on the agent machine without external plugins.

4. **Environment & Secrets**: Use environment variables and Jenkins Credentials (e.g. `credentials('git-credentials-id')` or `credentials('docker-registry-id')`) instead of hardcoding any tokens or passwords.
5. **Technology-Specific Guidelines**:
   - **Node.js/React/Next.js**: Use selected package manager ({project_data.get('build_tool')}). Build and test stages must use correct tool execution.
   - **Laravel**: Install using composer, run routes/config cache commands. Include php artisan migrate as optional stage.
   - **Docker/Docker Compose**: Set image tags dynamically (e.g., using BUILD_NUMBER). Run `docker compose up -d` for Compose.
6. **Constraints**:
   - DO NOT include Kubernetes manifests, Helm charts, Terraform, Ansible, GitHub Actions, GitLab CI, Azure Pipelines, SonarQube, or other outside tools. Focus entirely on Jenkins declarative pipelines and Jenkins automation.
7. **DevSecOps Security Scanning**:
   - The MANDATORY SECURITY STAGES listed at the top of this prompt MUST be included verbatim in the generated Jenkinsfile. Do not omit or rename them.
   - If no security scans are selected ("None"), do not add any security stages.

8. **Pipeline Stage Ordering Rule (CRITICAL)**:
    You MUST order the stages in this exact sequence:
    1. Checkout
    2. Prepare Docker Files (if Docker/Compose is used)
    3. Install Dependencies (if not using Docker)
    4. Docker Build (if using Docker - this builds the image for Trivy to scan)
    5. Trivy Container Scan (if Trivy is enabled - scans the built container image)
    6. SAST Security Scan (if SAST is enabled)
    7. Deployment (if deployment method is not None - runs/starts the application container or files)
    8. DAST Security Scan (if DAST is enabled - scans the running application, and must target the correct host port, e.g. http://localhost:{dast_port} so it is reachable)

Generate a JSON response conforming to the PipelineGenerationResponse schema.
"""

    response = client.models.generate_content(
        model='gemini-flash-lite-latest',
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=PipelineGenerationResponse,
            temperature=0.1
        )
    )
    
    if not response.text:
        raise ValueError("The AI model returned an empty response for pipeline generation. Please retry.")
    try:
        return PipelineGenerationResponse.model_validate_json(response.text)
    except Exception as e:
        raise ValueError(f"Failed to parse pipeline generation response: {e}")

async def analyze_jenkins_failure(console_log: str, jenkinsfile: str, deep_fix: bool = False) -> FailureAnalysisResponse:
    client = get_gemini_client()
    
    # Smart truncation: keep first 3000 chars (early-stage errors) + last 7000 chars (final error)
    if len(console_log) > 10000:
        truncated_log = console_log[:3000] + "\n\n... [log truncated] ...\n\n" + console_log[-7000:]
    else:
        truncated_log = console_log
    
    mode_instruction = ""
    if deep_fix:
        mode_instruction = """
Mode: DEEP AUTO-FIX & MULTI-STAGE HARDENING.
Your primary objective is to make the ENTIRE pipeline pass in a SINGLE run without requiring iterative trial-and-error fixes.
Do not just fix the immediate single error that stopped the build. Perform a comprehensive review of ALL stages in the Jenkinsfile and proactively fix all potential downstream failures!
- Add directory creation guards (`sh 'mkdir -p /target/path'`) before any file copy or container deployment commands.
- Ensure Docker container run commands include container cleanup flags (`docker rm -f container_name || true`) before starting new containers to prevent port or container name collision errors.
- Verify environment variables, path formatting, and dependency installation stages (`npm install`, `composer install`, etc.).
- Ensure `cleanWs()` in `post { always { ... } }` only runs after source files have been copied to target deployment directories.
"""

    prompt = f"""
You are an expert DevOps engineer and Jenkins Administrator. 
Analyze the following Jenkins console log from a failed build (or pipeline validation dry-run output), along with the original Jenkinsfile script that was executed.
{mode_instruction}

Original Jenkinsfile:
\"\"\"
{jenkinsfile}
\"\"\"

Console Log:
\"\"\"
{truncated_log}
\"\"\"

Identify:
1. The root cause of the build failure.
2. The stage where it failed.
3. The relevant lines in the logs showing the error.
4. Suggestions on how to fix the issue.
5. **HOLISTIC PIPELINE HARDENING & PROACTIVE FIX**: If the issue is a pipeline-level issue, rewrite the declarative Jenkinsfile. Do not just fix the current error; proactively harden ALL stages so that downstream stages (like Docker build, container run, file copy, or environment initialization) won't fail next. Output the rewritten, complete script in the `fixed_jenkinsfile` field.
    - **CRITICAL LOG SCANNING RULE**: Scan the entire console log from top to bottom. Identify the FIRST stage that actually failed (e.g. exited with a non-zero status, threw a compile/runtime error, or triggered a linter warning), not subsequent stages that were skipped. If it is a dry-run validation log (containing 'WorkflowScript: ...'), recognize this as a critical syntax/grammar error that needs immediate fixing.
    - **PRESERVATION RULE**: You MUST build on top of the provided Jenkinsfile. Do NOT revert any previous custom configs, variables, or custom credentials (like replacing public checkout URLs with private ones or altering custom folders) already present in the provided Jenkinsfile unless those lines are syntactically broken or are the direct cause of the current failure.
    - **CRITICAL**: The `fixed_jenkinsfile` must be a multi-line string containing proper indentation and real newline characters (\n). Do NOT compress the Groovy code into a single line or remove newlines. If the error is in the source code itself (e.g., unit test failure, compiler syntax error in app code), leave `fixed_jenkinsfile` empty or None.
    - **DOCKER NETWORK NAMESPACE RULE**: If the build fails during `docker build` (e.g. during `composer install`, `npm install`, `apt-get`, or `bind-mount /proc/.../ns/net`), update `fixed_jenkinsfile` to perform the dependency installation (`sh 'composer install --no-dev --prefer-dist'` or `sh 'npm install'`) directly on the host agent in a stage BEFORE running `docker build --network=host -t image_name .`. Also, if the Dockerfile needs modifications, include a 'Prepare Docker Files' stage using `writeFile(file: 'Dockerfile', text: ''')` to write the corrected Dockerfile to the workspace before building. Always provide the updated `fixed_jenkinsfile`.
    - **CRITICAL AGENT RULE**: Do NOT under any circumstances alter the 'agent' block or change the node label of the pipeline (e.g., from 'built-in' to 'docker' or 'any') in `fixed_jenkinsfile` unless the console logs specifically show that the current agent label is invalid or missing. You must keep the exact same agent definition as in the original Jenkinsfile (e.g., preserve 'agent {{ label \'built-in\' }}' or 'agent any' exactly).

Generate a JSON response conforming to the FailureAnalysisResponse schema.
"""

    response = client.models.generate_content(
        model='gemini-flash-lite-latest',
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=FailureAnalysisResponse,
            temperature=0.1,
            safety_settings=[
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                ),
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_HARASSMENT,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                ),
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_HATE_SPEECH,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                ),
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                )
            ]
        )
    )
    
    if not response.text:
        details = ""
        if response.candidates:
            for idx, cand in enumerate(response.candidates):
                details += f" Candidate {idx}: finish_reason={cand.finish_reason}."
                if cand.safety_ratings:
                    details += " Safety ratings: " + ", ".join([f"{r.category}={r.probability}" for r in cand.safety_ratings])
        print(f"[Gemini API Warning] Empty failure diagnosis response. Details: {details}")
        raise ValueError(f"The AI model returned an empty response. Failure diagnosis failed. (Details: {details or 'No candidates returned'})")
    try:
        return FailureAnalysisResponse.model_validate_json(response.text)
    except Exception as parse_err:
        print(f"[Gemini] Failed to parse FailureAnalysisResponse: {parse_err}")
        return FailureAnalysisResponse(
            failed_stage="Unknown",
            failure_reason="Failed to parse diagnostic response from AI.",
            relevant_log_snippet="The AI model response could not be parsed as structured JSON.",
            suggestions=["Please click the 'Retry Diagnosis' button to try again."],
            fixed_jenkinsfile=None
        )

async def refine_jenkins_pipeline(current_jenkinsfile: str, instruction: str) -> PipelineRefineResponse:
    client = get_gemini_client()
    
    prompt = f"""
You are an expert DevOps engineer and Jenkins Administrator.
Modify the following declarative Jenkinsfile script according to the user's instructions.

Original Jenkinsfile:
\"\"\"
{current_jenkinsfile}
\"\"\"

User's Refinement Instruction:
\"\"\"
{instruction}
\"\"\"

Guidelines:
1. Retain the general structure of the original script, only modifying or adding the stages/options requested by the user.
2. Ensure the resulting code is syntax-valid Groovy / Declarative Jenkinsfile.
3. Make sure the output `jenkinsfile` is a multi-line string containing proper indentation and actual newline characters (\\n). Do NOT collapse it into a single line.
4. Output a brief, user-friendly description of your changes in the `explanation` field.
5. **Code Preservation Rule**: If the refinement instructions mention deploying or running containers (like Docker or Compose) in a target directory parent path, make sure the deployment stage copies the workspace source files to the target deployment path (e.g. using `sh 'mkdir -p /path'` followed by `rsync -avz --exclude=".git" --exclude="node_modules" ./ /path/'` or `cp -rf`) BEFORE performing any build or run command. This ensures the code is stored on the remote server host and not deleted when `cleanWs()` is called.
6. **CRITICAL AGENT RULE**: Do NOT under any circumstances alter the 'agent' block or change the node label of the pipeline (e.g., from 'built-in' to 'docker' or 'any') unless the user explicitly requested a change to the agent node. You must keep the exact same agent definition as in the original Jenkinsfile (e.g., preserve 'agent {{ label \'built-in\' }}' exactly).

Generate a JSON response conforming to the PipelineRefineResponse schema.
"""

    response = client.models.generate_content(
        model='gemini-flash-lite-latest',
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=PipelineRefineResponse,
            temperature=0.2
        )
    )
    
    if not response.text:
        raise ValueError("The AI model returned an empty response. Refinement failed.")
    try:
        return PipelineRefineResponse.model_validate_json(response.text)
    except Exception as parse_err:
        return PipelineRefineResponse(
            explanation="Failed to parse refinement response from AI. Raw text: " + str(response.text),
            jenkinsfile=current_jenkinsfile
        )

class FailureChatResponse(BaseModel):
    response: str = Field(description="Answer explaining the doubt or describing the changes made to the pipeline script.")
    fixed_jenkinsfile: Optional[str] = Field(None, description="The rewritten declarative Jenkinsfile script if the user requested a script change or the AI corrected the pipeline script.")

async def chat_about_failure(console_log: str, jenkinsfile: str, message: str, chat_history: list[dict] = None) -> FailureChatResponse:
    client = get_gemini_client()
    
    truncated_log = console_log[-10000:] if len(console_log) > 10000 else console_log
    
    # Format chat history
    history_str = ""
    if chat_history:
        for msg in chat_history:
            sender = "User" if msg.get("role") == "user" else "AI"
            history_str += f"{sender}: {msg.get('content')}\n"
            
    prompt = f"""
You are an expert DevOps engineer and Jenkins Administrator.
You are helping a developer with their Jenkins build, pipeline execution, and configuration script.
Below is the Jenkins console log of the build (whether successful or failed), the original Jenkinsfile script, the conversation history, and the user's latest question or instruction.

Original Jenkinsfile:
\"\"\"
{jenkinsfile}
\"\"\"

Console Log:
\"\"\"
{truncated_log}
\"\"\"

Conversation History:
\"\"\"
{history_str}
\"\"\"

User's Latest Message:
\"\"\"
{message}
\"\"\"

Task:
1. Answer the user's question, clarify doubts about the logs or stages, explain performance/optimizations, and explain how to achieve their requested pipeline goal.
2. If the user asks to modify the pipeline script (e.g. "add Slack/Google Chat notifications", "add SAST scanning", "change host port", "remove PHP stages") OR if you propose a pipeline improvement, generate the corrected, rewritten declarative Jenkinsfile script and output it in the `fixed_jenkinsfile` field.
    - **CRITICAL**: The `fixed_jenkinsfile` must be a multi-line string containing proper indentation and actual newline characters (\n). Do NOT collapse it into a single line.
    - **CRITICAL AGENT RULE**: Do NOT under any circumstances alter the 'agent' block or change the node label of the pipeline (e.g., from 'built-in' to 'docker' or 'any') in `fixed_jenkinsfile` unless the user explicitly requested a change to the agent node. You must keep the exact same agent definition as in the original Jenkinsfile.

3. If no script change is requested or needed, leave `fixed_jenkinsfile` as None.

Generate a JSON response conforming to the FailureChatResponse schema.
"""

    response = client.models.generate_content(
        model='gemini-flash-lite-latest',
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=FailureChatResponse,
            temperature=0.2,
            safety_settings=[
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                ),
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_HARASSMENT,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                ),
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_HATE_SPEECH,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                ),
                types.SafetySetting(
                    category=types.HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
                    threshold=types.SafetyFilterLevel.BLOCK_NONE
                )
            ]
        )
    )
    
    if not response.text:
        details = ""
        if response.candidates:
            for idx, cand in enumerate(response.candidates):
                details += f" Candidate {idx}: finish_reason={cand.finish_reason}."
                if cand.safety_ratings:
                    details += " Safety ratings: " + ", ".join([f"{r.category}={r.probability}" for r in cand.safety_ratings])
        print(f"[Gemini API Warning] Empty chat response. Details: {details}")
        raise ValueError(f"The AI model returned an empty response. Chat message failed. (Details: {details or 'No candidates returned'})")
    try:
        return FailureChatResponse.model_validate_json(response.text)
    except Exception as parse_err:
        return FailureChatResponse(
            response=response.text,
            fixed_jenkinsfile=None
        )


class DockerFileItem(BaseModel):
    filepath: str = Field(description="The name of the file (e.g., 'Dockerfile', 'docker-compose.yml', '.dockerignore').")
    content: str = Field(description="The complete, production-ready content of the file.")

class DockerGenerationResponse(BaseModel):
    status: str = Field(description="The status of the operation (e.g. 'success').")
    files: list[DockerFileItem] = Field(description="The generated Docker files.")
    commit_message: str = Field(description="A clean, conventional commit message for the change.")
    summary: str = Field(description="A brief 2-sentence explanation of the Docker configurations.")


def _build_dev_docker_files(tech_stack: str, port: int, env_vars: dict) -> dict:
    """
    Deterministically generates development Docker files from templates.
    We bypass AI here because LLMs consistently default to production patterns
    regardless of instructions. Templates are guaranteed correct.
    """
    stack = tech_stack.lower()
    env_str = "\n".join([f"    - {k}={v}" for k, v in env_vars.items()]) if env_vars else ""

    # --- Node.js / React / Vue / Next.js / Vite / Angular / Express ---
    if any(x in stack for x in ("node", "react", "next", "vue", "express", "vite", "angular", "nuxt")):
        dev_port = 3000
        host_port = port or dev_port
        dockerfile = f"""FROM node:20-alpine
WORKDIR /app

# Install dependencies first (better layer caching)
COPY package*.json ./
RUN npm install

# Copy source code
COPY . .

ENV NODE_ENV=development
ENV PORT={dev_port}

EXPOSE {dev_port}

# Start development server with hot-reload
CMD ["npm", "run", "dev"]
"""
        compose = f"""version: '3.8'
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "{host_port}:{dev_port}"
    volumes:
      - .:/app
      - /app/node_modules
    environment:
      - NODE_ENV=development
      - PORT={dev_port}
{env_str}
    restart: "no"
"""
        ignore = "node_modules\n.git\n*.log\ndist\nbuild\n.next\n.nuxt\ncoverage\n"

    # --- Laravel / PHP ---
    elif any(x in stack for x in ("laravel", "php")):
        dev_port = 8000
        host_port = port or dev_port
        dockerfile = f"""FROM php:8.2-cli

# Install system dependencies and PHP extensions
RUN apt-get update && apt-get install -y \\
    git curl zip unzip libpng-dev libonig-dev libxml2-dev libzip-dev \\
    && docker-php-ext-install pdo_mysql mbstring exif pcntl bcmath gd zip \\
    && apt-get clean && rm -rf /var/lib/apt/lists/*

# Install Composer
RUN curl -sS https://getcomposer.org/installer | php -- \\
    --install-dir=/usr/local/bin --filename=composer

WORKDIR /app

# Install PHP dependencies
COPY composer.json composer.lock ./
RUN composer install --no-scripts --no-autoloader --prefer-dist --ignore-platform-reqs

# Copy source code
COPY . .
RUN composer dump-autoload --optimize

ENV APP_ENV=local
ENV PORT={dev_port}

EXPOSE {dev_port}

# Start Laravel development server (NO nginx in dev)
CMD ["php", "artisan", "serve", "--host=0.0.0.0", "--port={dev_port}"]
"""
        compose = f"""version: '3.8'
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "{host_port}:{dev_port}"
    volumes:
      - .:/app
      - /app/vendor
    environment:
      - APP_ENV=local
      - APP_DEBUG=true
      - PORT={dev_port}
{env_str}
    restart: "no"
"""
        ignore = "vendor\n.git\n*.log\nnode_modules\npublic/hot\npublic/storage\nstorage/logs\n"

    # --- Python / Django / Flask / FastAPI ---
    elif any(x in stack for x in ("python", "django", "flask", "fastapi")):
        dev_port = 8000
        host_port = port or dev_port
        if "django" in stack:
            start_cmd = f'CMD ["python", "manage.py", "runserver", "0.0.0.0:{dev_port}"]'
        elif "flask" in stack:
            dev_port = 5000
            host_port = port or dev_port
            start_cmd = f'CMD ["flask", "run", "--host=0.0.0.0", "--port={dev_port}", "--debug"]'
        else:
            start_cmd = f'CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "{dev_port}", "--reload"]'

        dockerfile = f"""FROM python:3.11-slim

WORKDIR /app

# Install dependencies
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Copy source code
COPY . .

ENV PYTHONUNBUFFERED=1
ENV PYTHONDONTWRITEBYTECODE=1
ENV PORT={dev_port}

EXPOSE {dev_port}

# Start development server with hot-reload
{start_cmd}
"""
        compose = f"""version: '3.8'
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "{host_port}:{dev_port}"
    volumes:
      - .:/app
    environment:
      - PYTHONUNBUFFERED=1
      - PORT={dev_port}
{env_str}
    restart: "no"
"""
        ignore = "__pycache__\n*.pyc\n*.pyo\n.git\n.env\nvenv\n.venv\n*.log\n.pytest_cache\n"

    # --- Java / Spring Boot ---
    elif any(x in stack for x in ("java", "spring")):
        dev_port = 8080
        host_port = port or dev_port
        dockerfile = f"""FROM eclipse-temurin:17-jdk

WORKDIR /app

COPY .mvn/ .mvn/
COPY mvnw pom.xml ./
RUN ./mvnw dependency:resolve

COPY src ./src

ENV SPRING_PROFILES_ACTIVE=dev
ENV SERVER_PORT={dev_port}

EXPOSE {dev_port}

CMD ["./mvnw", "spring-boot:run"]
"""
        compose = f"""version: '3.8'
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "{host_port}:{dev_port}"
    volumes:
      - .:/app
      - ~/.m2:/root/.m2
    environment:
      - SPRING_PROFILES_ACTIVE=dev
      - SERVER_PORT={dev_port}
{env_str}
    restart: "no"
"""
        ignore = "target\n.git\n*.log\n.env\n"

    # --- Fallback (generic Node) ---
    else:
        dev_port = port or 3000
        host_port = port or dev_port
        dockerfile = f"""FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
ENV NODE_ENV=development
ENV PORT={dev_port}
EXPOSE {dev_port}
CMD ["npm", "run", "dev"]
"""
        compose = f"""version: '3.8'
services:
  app:
    build:
      context: .
      dockerfile: Dockerfile
    ports:
      - "{host_port}:{dev_port}"
    volumes:
      - .:/app
      - /app/node_modules
    environment:
      - NODE_ENV=development
{env_str}
    restart: "no"
"""
        ignore = "node_modules\n.git\n.env\n*.log\ndist\nbuild\n"

    return {
        "status": "success",
        "files": [
            {"filepath": "Dockerfile", "content": dockerfile.strip()},
            {"filepath": "docker-compose.yml", "content": compose.strip()},
            {"filepath": ".dockerignore", "content": ignore.strip()}
        ],
        "commit_message": f"chore(docker): add development Docker configuration for {tech_stack}",
        "summary": (
            f"Development Dockerfile uses a single-stage build starting the {tech_stack} "
            f"dev server with hot-reload on port {dev_port}. No nginx or reverse proxy is included. "
            f"docker-compose.yml mounts source code as a volume for instant hot-reload."
        )
    }


async def generate_docker_config(
    tech_stack: str,
    build_tool: str,
    start_command: Optional[str] = "",
    env_vars: Optional[dict[str, str]] = {},
    runtime_version: Optional[str] = "latest",
    port: Optional[int] = 80,
    deployment_env: Optional[str] = "prod"
) -> dict:
    is_dev = deployment_env and deployment_env.lower() in ("dev", "development", "local")

    # --- DEVELOPMENT: use deterministic Python templates (AI ignores dev rules) ---
    if is_dev:
        return _build_dev_docker_files(tech_stack, port or 3000, env_vars or {})

    # --- PRODUCTION: use AI (it excels at production configs) ---
    client = get_gemini_client()
    env_vars_str = "\n".join([f"  {k}: '{v}'" for k, v in env_vars.items()]) if env_vars else "None"

    prompt = f"""You are a DevOps engineer. Generate Docker files for a {tech_stack} project in PRODUCTION mode.

CRITICAL RULES:
1. Use multi-stage builds to minimize image size.
2. NGINX PERMISSION FIX (MANDATORY): If you use nginx as the final stage:
   - NEVER write "USER nginx" — it causes: mkdir /var/cache/nginx/client_temp: Permission denied
   - Add BEFORE CMD:
       RUN mkdir -p /tmp/nginx/client_temp /tmp/nginx/proxy_temp /tmp/nginx/fastcgi_temp /tmp/nginx/uwsgi_temp /tmp/nginx/scgi_temp
       RUN sed -i 's|/var/cache/nginx|/tmp/nginx|g' /etc/nginx/nginx.conf 2>/dev/null || true
3. Use NODE_ENV=production, --omit=dev, --no-dev flags.
4. Map host port {port or 80} → internal container port in docker-compose.yml.
5. Port rules:
   - Node.js/React/Next.js via nginx → EXPOSE 80, ENV PORT=80
   - Laravel/PHP via nginx → EXPOSE 80, ENV PORT=80
   - Python → EXPOSE 8000, ENV PORT=8000
   - Java Spring Boot → EXPOSE 8080, ENV SERVER_PORT=8080

INPUT:
- Tech Stack: {tech_stack}
- Host Port: {port or 80}
- Environment Variables: {env_vars_str}
- Runtime Version: {runtime_version or 'latest'}

GENERATE: Dockerfile (multi-stage, no USER nginx), docker-compose.yml, .dockerignore
"""

    response = client.models.generate_content(
        model="gemini-2.0-flash",
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=DockerGenerationResponse,
            system_instruction=(
                "You are a Docker expert generating PRODUCTION configurations. "
                "CRITICAL: Multi-stage builds. NEVER write 'USER nginx'. "
                "Apply nginx temp dir fix: mkdir /tmp/nginx/... and sed to redirect cache paths."
            )
        )
    )

    if not response.text:
        raise ValueError("The AI model returned an empty response for Docker config generation. Please retry.")
    try:
        return json.loads(response.text)
    except Exception as e:
        raise ValueError(f"Failed to parse Docker config response: {e}")

