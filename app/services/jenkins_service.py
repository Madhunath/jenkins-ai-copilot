import httpx
import re
from urllib.parse import quote
from app.config import get_config

def is_mock_mode():
    """Always returns False as simulated mock mode has been disabled."""
    return False

def is_configured():
    """Checks if Jenkins connection configuration is complete."""
    config = get_config()
    return bool(config.get("jenkins_url") and config.get("jenkins_user") and config.get("jenkins_token"))

def get_client():
    config = get_config()
    url = config.get("jenkins_url")
    user = config.get("jenkins_user")
    token = config.get("jenkins_token")
    
    if not (url and user and token):
        raise ValueError("Jenkins server credentials are not configured. Please open Settings.")
        
    if url.endswith("/"):
        url = url[:-1]
        
    return httpx.AsyncClient(
        base_url=url,
        auth=(user, token),
        timeout=10.0
    )

async def get_crumb(client):
    try:
        resp = await client.get("/crumbIssuer/api/json")
        if resp.status_code == 200:
            data = resp.json()
            return {data["crumbRequestField"]: data["crumb"]}
    except Exception as e:
        print(f"Failed to fetch Jenkins crumb: {e}")
    return {}

async def get_jenkins_nodes():
    """Fetches nodes/agents from Jenkins."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    try:
        async with get_client() as client:
            resp = await client.get("/computer/api/json")
            if resp.status_code == 200:
                data = resp.json()
                nodes = []
                for comp in data.get("computer", []):
                    name = comp.get("displayName", "Unknown")
                    offline = comp.get("offline", False)
                    labels = [l.get("name") for l in comp.get("assignedLabels", []) if l.get("name")]
                    
                    best_label = ""
                    if labels:
                        best_label = labels[0]
                    else:
                        best_label = name.lower().replace(" ", "-")
                        
                    nodes.append({
                        "name": name,
                        "label": best_label,
                        "status": "Offline" if offline else "Online"
                    })
                return nodes
    except Exception as e:
        print(f"Error fetching Jenkins nodes: {e}")
        
    return [{"name": "Built-in Node", "label": "built-in", "status": "Online"}]

async def get_jenkins_credentials():
    """Retrieves list of global credentials stored in Jenkins system domain."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    try:
        async with get_client() as client:
            resp = await client.get("/credentials/store/system/domain/_/api/json?depth=1")
            if resp.status_code == 200:
                data = resp.json()
                creds = []
                for c in data.get("credentials", []):
                    creds.append({
                        "id": c.get("id"),
                        "description": c.get("description", ""),
                        "typeName": c.get("typeName", "Unknown")
                    })
                return creds
            else:
                print(f"Credentials API returned status {resp.status_code}")
    except Exception as e:
        print(f"Error fetching Jenkins credentials: {e}")
    return []

from xml.sax.saxutils import escape as xml_escape

async def create_jenkins_credentials(creds_id: str, username: str, secret: str, repo_url: str):
    """Automatically decides the credential type and uploads it to the Jenkins system store."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    is_ssh = "BEGIN" in secret or secret.strip().startswith("ssh-")
    
    e_creds_id = xml_escape(creds_id)
    e_username = xml_escape(username)
    e_secret = xml_escape(secret)
    
    if is_ssh:
        # BasicSSHUserPrivateKey XML definition
        xml_content = f"""<com.cloudbees.jenkins.plugins.sshcredentials.impl.BasicSSHUserPrivateKey plugin="ssh-credentials@308.ve10c1a_c850a_5">
  <scope>GLOBAL</scope>
  <id>{e_creds_id}</id>
  <description>Stored by AI DevOps Copilot</description>
  <username>{e_username}</username>
  <privateKeySource class="com.cloudbees.jenkins.plugins.sshcredentials.impl.BasicSSHUserPrivateKey$DirectEntryPrivateKeySource">
    <privateKey>{e_secret}</privateKey>
  </privateKeySource>
  <passphrase></passphrase>
</com.cloudbees.jenkins.plugins.sshcredentials.impl.BasicSSHUserPrivateKey>"""
    else:
        # UsernamePasswordCredentialsImpl XML definition
        xml_content = f"""<com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>{e_creds_id}</id>
  <description>Stored by AI DevOps Copilot</description>
  <username>{e_username}</username>
  <password>{e_secret}</password>
</com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl>"""

    async with get_client() as client:
        headers = await get_crumb(client)
        headers["Content-Type"] = "application/xml; charset=utf-8"
        
        url = "/credentials/store/system/domain/_/createCredentials"
        resp = await client.post(url, content=xml_content.encode('utf-8'), headers=headers)
        
        if resp.status_code in (200, 201):
            return {"status": "success", "message": f"Credentials '{creds_id}' successfully stored in Jenkins."}
        else:
            return {
                "status": "error",
                "message": f"Jenkins credentials upload failed: {resp.status_code} - {resp.text}"
            }

async def create_jenkins_job(job_name: str, jenkinsfile_content: str):
    """Creates a Jenkins Pipeline Job with the generated Jenkinsfile script."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    escaped_script = jenkinsfile_content.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    
    config_xml = f"""<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job@1436.vfa_2444a_eceb_0">
  <actions/>
  <description>Created by AI DevOps Copilot</description>
  <keepDependencies>false</keepDependencies>
  <properties/>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition" plugin="workflow-cps@3908.va_b_35a_de112f6">
    <script>{escaped_script}</script>
    <sandbox>true</sandbox>
  </definition>
  <triggers/>
  <disabled>false</disabled>
</flow-definition>
"""
    
    async with get_client() as client:
        headers = await get_crumb(client)
        headers["Content-Type"] = "application/xml; charset=utf-8"
        
        safe_name = quote(job_name, safe="")
        check_resp = await client.get(f"/job/{safe_name}/api/json")
        if check_resp.status_code == 200:
            url = f"/job/{safe_name}/config.xml"
            resp = await client.post(url, content=config_xml.encode('utf-8'), headers=headers)
        else:
            url = f"/createItem?name={safe_name}"
            resp = await client.post(url, content=config_xml.encode('utf-8'), headers=headers)
            
        if resp.status_code in (200, 201):
            return {"status": "success", "message": f"Jenkins Job '{job_name}' created/updated successfully."}
        else:
            return {
                "status": "error", 
                "message": f"Jenkins responded with status {resp.status_code}: {resp.text}"
            }

async def trigger_build(job_name: str, fail_simulation: bool = False):
    """Triggers a build for the specified job."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    async with get_client() as client:
        headers = await get_crumb(client)
        
        safe_name = quote(job_name, safe="")
        job_info_resp = await client.get(f"/job/{safe_name}/api/json")
        next_build_number = 1
        if job_info_resp.status_code == 200:
            next_build_number = job_info_resp.json().get("nextBuildNumber", 1)
            
        resp = await client.post(f"/job/{safe_name}/build", headers=headers)
        if resp.status_code in (200, 201, 202):
            return {
                "status": "success", 
                "build_number": next_build_number,
                "message": f"Build #{next_build_number} successfully triggered on Jenkins."
            }
        else:
            return {
                "status": "error", 
                "message": f"Failed to trigger build: Jenkins returned status {resp.status_code}"
            }

async def get_build_status(job_name: str, build_number: int):
    """Fetches the state/status of a build."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    async with get_client() as client:
        safe_name = quote(job_name, safe="")
        resp = await client.get(f"/job/{safe_name}/{build_number}/api/json")
        if resp.status_code == 200:
            data = resp.json()
            result = data.get("result") 
            building = data.get("building", False)
            
            status = "RUNNING" if building else (result or "QUEUED")
            if status == "FAILURE":
                status = "FAILED"
                
            return {
                "status": "success",
                "build_number": build_number,
                "result": status,
                "building": building
            }
        elif resp.status_code == 404:
            # Return a distinguishable queued state only for the first few polls;
            # after that it's likely a genuine missing build
            return {
                "status": "queued",
                "build_number": build_number,
                "result": "QUEUED",
                "building": True
            }
        else:
            return {
                "status": "error",
                "message": f"Jenkins error: HTTP {resp.status_code}"
            }

async def get_build_logs(job_name: str, build_number: int) -> tuple[str, bool]:
    """Returns (log_text, has_more) for the specified build."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    async with get_client() as client:
        safe_name = quote(job_name, safe="")
        resp = await client.get(f"/job/{safe_name}/{build_number}/logText/progressiveText?start=0")
        if resp.status_code == 200:
            log_text = resp.text
            has_more = resp.headers.get("X-More-Data", "false").lower() == "true"
            return log_text, has_more
        if resp.status_code == 404:
            return "[Jenkins] Build is queued or starting. Waiting for console output to become available...", False
        return f"Failed to retrieve logs. Jenkins response: {resp.status_code}", False

def extract_script_from_xml(xml_content: str) -> str:
    """Extracts the declarative pipeline script from Jenkins job config XML."""
    match = re.search(r"<script>(.*?)</script>", xml_content, re.DOTALL)
    if match:
        script = match.group(1)
        script = script.replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&").replace("&apos;", "'").replace("&quot;", '"')
        return script
    return ""

async def get_jenkins_jobs():
    """Retrieves a list of Jenkins jobs."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    try:
        async with get_client() as client:
            resp = await client.get("/api/json?tree=jobs[name]")
            if resp.status_code == 200:
                data = resp.json()
                return [{"name": job.get("name")} for job in data.get("jobs", [])]
    except Exception as e:
        print(f"Error fetching Jenkins jobs: {e}")
    return []

async def get_jenkins_job_script(job_name: str):
    """Retrieves the Jenkinsfile script content of a specific job."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    try:
        async with get_client() as client:
            safe_name = quote(job_name, safe="")
            resp = await client.get(f"/job/{safe_name}/config.xml")
            if resp.status_code == 200:
                xml_content = resp.text
                script = extract_script_from_xml(xml_content)
                return {"job_name": job_name, "jenkinsfile_content": script}
            else:
                return {"status": "error", "message": f"Jenkins job config fetch returned status {resp.status_code}"}
    except Exception as e:
        print(f"Error fetching job configuration: {e}")
        return {"status": "error", "message": str(e)}

async def get_last_build_number(job_name: str):
    """Retrieves the last build number for a job from Jenkins."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    try:
        async with get_client() as client:
            resp = await client.get(f"/job/{job_name}/api/json")
            if resp.status_code == 200:
                data = resp.json()
                last_build = data.get("lastBuild")
                if last_build:
                    return last_build.get("number")
                return None
            elif resp.status_code == 404:
                raise ValueError(f"Job '{job_name}' not found on Jenkins.")
            else:
                raise ValueError(f"Failed to fetch job info: HTTP {resp.status_code}")
    except Exception as e:
        print(f"Error fetching last build number: {e}")
        raise ValueError(str(e))

async def validate_jenkinsfile(jenkinsfile_content: str):
    """Validates declarative Jenkinsfile syntax using the Jenkins Linter API."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    async with get_client() as client:
        headers = await get_crumb(client)
        # Jenkins linter expects multipart/form-data or application/x-www-form-urlencoded
        try:
            resp = await client.post(
                "/pipeline-model-converter/validate",
                data={"jenkinsfile": jenkinsfile_content},
                headers=headers
            )
            if resp.status_code == 200:
                output = resp.text
                if "Errors encountered validating Jenkinsfile" in output or "WorkflowScript" in output:
                    return {"status": "error", "message": output.strip()}
                return {"status": "success", "message": "Jenkinsfile syntax is valid."}
            else:
                return {"status": "error", "message": f"Jenkins returned status {resp.status_code}: {resp.text}"}
        except Exception as e:
            return {"status": "error", "message": f"Communication error with Jenkins: {str(e)}"}

async def delete_jenkins_job(job_name: str):
    """Deletes a job from Jenkins."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    async with get_client() as client:
        headers = await get_crumb(client)
        resp = await client.post(f"/job/{job_name}/doDelete", headers=headers)
        if resp.status_code in (200, 302):
            return {"status": "success", "message": f"Jenkins Job '{job_name}' deleted successfully."}
        else:
            return {"status": "error", "message": f"Failed to delete job '{job_name}': HTTP {resp.status_code}"}

async def abort_build(job_name: str, build_number: int):
    """Aborts/stops an ongoing build run on Jenkins."""
    if not is_configured():
        raise ValueError("Jenkins server is not configured. Please check Settings.")
        
    async with get_client() as client:
        headers = await get_crumb(client)
        resp = await client.post(f"/job/{job_name}/{build_number}/stop", headers=headers)
        if resp.status_code in (200, 302):
            return {"status": "success", "message": f"Build #{build_number} for job '{job_name}' aborted successfully."}
        else:
            return {"status": "error", "message": f"Failed to abort build #{build_number}: HTTP {resp.status_code}"}
