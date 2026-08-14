// Global State
let currentStep = 1;
let currentTab = 'pipeline-tab';
let generatedData = null;
let currentBuildNumber = null;
let currentJobName = null;
let isPolling = false;
let pollingInterval = null;
let buildDurationSeconds = 0;
let durationInterval = null;
let rawLogText = "";
let generatedDockerData = null;
let activeDockerFile = "Dockerfile";
let isDiagnosingFailure = false;
let lastDryRunError = null;

// Initialize on Load
document.addEventListener("DOMContentLoaded", () => {
    init();
});

async function init() {
    // Initialise Icons
    lucide.createIcons();
    
    // Fetch Configuration status
    await fetchConfig();
    
    // Fetch Jenkins Nodes/Agents list
    await fetchJenkinsNodes();
    
    // Fetch Jenkins Credentials list
    await fetchJenkinsCredentials();
    
    // Fetch historical jobs list
    await refreshPipelineHistory();

    
    // Bind Scroll events for the code editor
    const textarea = document.getElementById("jenkinsfile-editor");
    const pre = document.getElementById("jenkinsfile-highlight-pre");
    if (textarea && pre) {
        textarea.addEventListener("scroll", () => {
            pre.scrollTop = textarea.scrollTop;
            pre.scrollLeft = textarea.scrollLeft;
        });
    }

    // Bind Scroll events for the proposed AI fix editor
    const diagTextarea = document.getElementById("diag-fixed-editor");
    const diagPre = document.getElementById("diag-fixed-highlight-pre");
    if (diagTextarea && diagPre) {
        diagTextarea.addEventListener("scroll", () => {
            diagPre.scrollTop = diagTextarea.scrollTop;
            diagPre.scrollLeft = diagTextarea.scrollLeft;
        });
    }

    // Bind Scroll events for the Docker editor
    const dockerTextarea = document.getElementById("docker-editor");
    const dockerPre = document.getElementById("docker-highlight-pre");
    if (dockerTextarea && dockerPre) {
        dockerTextarea.addEventListener("scroll", () => {
            dockerPre.scrollTop = dockerTextarea.scrollTop;
            dockerPre.scrollLeft = dockerTextarea.scrollLeft;
        });
    }

    
    // Bind click for settings modal trigger
    document.getElementById("settings-btn").addEventListener("click", () => {
        toggleSettingsModal(true);
    });
    
    // Bind repo-url and project-name inputs to live deployment path updates
    document.getElementById("repo-url").addEventListener("input", updateResolvedPathPreview);
    document.getElementById("project-name").addEventListener("input", updateResolvedPathPreview);

    // Load persisted state if exists
    loadStateFromLocalStorage();
    
    // Bind auto-save to input events
    const autoSaveInputs = [
        "project-name", "repo-url", "git-branch", "git-credentials-select",
        "jenkins-agent", "tech-stack", "build-tool", "deployment-method",
        "deployment-env", "deployment-path-select", "custom-deployment-path",
        "publish-registry"
    ];
    autoSaveInputs.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            const eventType = el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input";
            el.addEventListener(eventType, saveStateToLocalStorage);
        }
    });
}


// Fetch Configurations
async function fetchConfig() {
    try {
        const resp = await fetch("/api/config");
        if (resp.ok) {
            const config = await resp.json();
            
            // Populate form values
            document.getElementById("settings-gemini-key").value = config.gemini_api_key || "";
            document.getElementById("settings-jenkins-url").value = config.jenkins_url || "";
            document.getElementById("settings-jenkins-user").value = config.jenkins_user || "";
            document.getElementById("settings-jenkins-token").value = config.jenkins_token || "";
            
            updateConnectionBadge(config.is_configured);
        }
    } catch (e) {
        console.error("Failed to load configurations", e);
        showToast("Error loading server configs");
    }
}

// Fetch Jenkins Agent Nodes
async function fetchJenkinsNodes() {
    try {
        const resp = await fetch("/api/jenkins/nodes");
        if (resp.ok) {
            const nodes = await resp.json();
            const selectEl = document.getElementById("jenkins-agent");
            selectEl.innerHTML = "";
            
            // Add a default "any" option
            const anyOpt = document.createElement("option");
            anyOpt.value = "any";
            anyOpt.innerText = "Any Available Node (any)";
            selectEl.appendChild(anyOpt);
            
            nodes.forEach(node => {
                const opt = document.createElement("option");
                opt.value = node.label;
                opt.innerText = `${node.name} (label: '${node.label}') [${node.status}]`;
                if (node.status === "Offline") {
                    opt.disabled = true;
                    opt.innerText += " - Offline";
                }
                selectEl.appendChild(opt);
            });
        }
    } catch (e) {
        console.error("Failed to fetch Jenkins nodes", e);
    }
}

// Fetch Stored Jenkins Credentials
async function fetchJenkinsCredentials(selectValueToSet = null) {
    try {
        const resp = await fetch("/api/jenkins/credentials");
        if (resp.ok) {
            const creds = await resp.json();
            const selectEl = document.getElementById("git-credentials-select");
            
            // Save state
            const currentSelected = selectValueToSet || selectEl.value;
            
            // Clear existing options except default public and add-new option
            selectEl.innerHTML = '<option value="none">Public Repository (No Credentials)</option>';
            
            creds.forEach(c => {
                const opt = document.createElement("option");
                opt.value = c.id;
                opt.innerText = `${c.id} (${c.typeName}) - ${c.description || 'No description'}`;
                selectEl.appendChild(opt);
            });
            
            // Re-append "Store New" option
            const newOpt = document.createElement("option");
            newOpt.value = "new";
            newOpt.innerText = "-- Store New Credentials --";
            selectEl.appendChild(newOpt);
            
            // Restore selection
            selectEl.value = currentSelected;
            handleCredentialsTypeChange();
        }
    } catch (e) {
        console.error("Failed to fetch credentials list", e);
    }
}

// Fetch list of created pipeline jobs from Jenkins/mock database
async function refreshPipelineHistory() {
    try {
        const resp = await fetch("/api/jenkins/jobs");
        if (resp.ok) {
            const jobs = await resp.json();
            const selectEl = document.getElementById("pipeline-history-select");
            
            // Clear existing except default placeholder
            selectEl.innerHTML = '<option value="">-- Load Job --</option>';
            
            jobs.forEach(job => {
                const opt = document.createElement("option");
                opt.value = job.name;
                opt.innerText = job.name;
                selectEl.appendChild(opt);
            });
        }
    } catch (e) {
        console.error("Failed to fetch pipeline history", e);
    }
}

async function loadHistoricalPipeline() {
    const selectEl = document.getElementById("pipeline-history-select");
    const jobName = selectEl.value;
    if (!jobName) {
        resetWizardInputs();
        return;
    }
    
    try {
        const resp = await fetch(`/api/jenkins/job/${jobName}`);
        if (resp.ok) {
            const data = await resp.json();
            
            // Parse base project name and environment from job name suffix
            let baseProjectName = data.job_name;
            let envVal = "dev";
            if (data.job_name.endsWith("-dev")) {
                baseProjectName = data.job_name.substring(0, data.job_name.length - 4);
                envVal = "dev";
            } else if (data.job_name.endsWith("-qa")) {
                baseProjectName = data.job_name.substring(0, data.job_name.length - 3);
                envVal = "qa";
            } else if (data.job_name.endsWith("-prod")) {
                baseProjectName = data.job_name.substring(0, data.job_name.length - 5);
                envVal = "prod";
            }
            
            document.getElementById("project-name").value = baseProjectName;
            
            const envSelect = document.getElementById("deployment-env");
            if (envSelect) {
                envSelect.value = envVal;
            }
            
            // Populate Jenkinsfile textarea & highlight
            const editor = document.getElementById("jenkinsfile-editor");
            editor.value = data.jenkinsfile_content;
            updateEditorHighlight();
            
            // Parse configuration from Jenkinsfile content
            const parsedConfig = parseJenkinsfileConfig(data.jenkinsfile_content);
            
            // Populate wizard inputs
            if (parsedConfig.repoUrl) document.getElementById("repo-url").value = parsedConfig.repoUrl;
            if (parsedConfig.branch) document.getElementById("git-branch").value = parsedConfig.branch;
            if (parsedConfig.deploymentPath) {
                // Restore deployment path — try both the select and custom input
                const deployPathSelect = document.getElementById("deployment-path-select");
                const customPathInput = document.getElementById("custom-deployment-path");
                if (deployPathSelect && customPathInput) {
                    deployPathSelect.value = "custom";
                    customPathInput.value = parsedConfig.deploymentPath;
                    handleDeployPathSelectChange("custom");
                }
            }
            
            // Set Git credentials selection
            const credsSelect = document.getElementById("git-credentials-select");
            if (credsSelect) {
                let exists = false;
                for (let i = 0; i < credsSelect.options.length; i++) {
                    if (credsSelect.options[i].value === parsedConfig.credentialsId) {
                        exists = true;
                        break;
                    }
                }
                if (exists) {
                    credsSelect.value = parsedConfig.credentialsId;
                } else if (parsedConfig.credentialsId !== "none") {
                    const opt = document.createElement("option");
                    opt.value = parsedConfig.credentialsId;
                    opt.innerText = parsedConfig.credentialsId;
                    credsSelect.appendChild(opt);
                    credsSelect.value = parsedConfig.credentialsId;
                } else {
                    credsSelect.value = "none";
                }
            }
            
            // Set agent
            const agentSelect = document.getElementById("jenkins-agent");
            if (agentSelect) {
                let exists = false;
                for (let i = 0; i < agentSelect.options.length; i++) {
                    if (agentSelect.options[i].value === parsedConfig.jenkinsAgent) {
                        exists = true;
                        break;
                    }
                }
                if (exists) {
                    agentSelect.value = parsedConfig.jenkinsAgent;
                } else {
                    // Do NOT append or select unsupported agent nodes like "docker"! 
                    // Fallback to the current wizard value or the default "built-in" node to prevent queue block.
                    console.warn(`Loaded agent label '${parsedConfig.jenkinsAgent}' is not available on the server. Defaulting to built-in.`);
                    agentSelect.value = "built-in";
                }
            }
            
            // Tech stack cards sync
            const techSelect = document.getElementById("tech-stack");
            if (techSelect) {
                techSelect.value = parsedConfig.techStack;
                const cards = document.querySelectorAll('.select-card[data-group="stack"]');
                cards.forEach(c => {
                    if (c.getAttribute("data-value") === parsedConfig.techStack) c.classList.add("selected");
                    else c.classList.remove("selected");
                });
                handleStackChange(parsedConfig.techStack);
            }
            
            // Build tool cards sync
            const toolSelect = document.getElementById("build-tool");
            if (toolSelect) {
                toolSelect.value = parsedConfig.buildTool;
                const cards = document.querySelectorAll('.select-card[data-group="tool"]');
                cards.forEach(c => {
                    if (c.getAttribute("data-value") === parsedConfig.buildTool) c.classList.add("selected");
                    else c.classList.remove("selected");
                });
            }
            
            // Deployment method cards sync
            const deploySelect = document.getElementById("deployment-method");
            if (deploySelect) {
                deploySelect.value = parsedConfig.deploymentMethod;
                const cards = document.querySelectorAll('.select-card[data-group="deploy"]');
                cards.forEach(c => {
                    if (c.getAttribute("data-value") === parsedConfig.deploymentMethod) c.classList.add("selected");
                    else c.classList.remove("selected");
                });
                handleDeployChange(parsedConfig.deploymentMethod);
            }
            
            // DevSecOps multi-select checkboxes sync
            if (parsedConfig.securityScans && Array.isArray(parsedConfig.securityScans)) {
                if (document.getElementById("sec-trivy")) document.getElementById("sec-trivy").checked = parsedConfig.securityScans.includes("trivy");
                if (document.getElementById("sec-sast"))  document.getElementById("sec-sast").checked  = parsedConfig.securityScans.includes("sast");
                if (document.getElementById("sec-dast"))  document.getElementById("sec-dast").checked  = parsedConfig.securityScans.includes("dast");
            }
            
            // Environment Variables sync
            const envContainer = document.getElementById("wizard-env-vars-container");
            if (envContainer) {
                envContainer.innerHTML = "";
                Object.entries(parsedConfig.envVars).forEach(([k, v]) => {
                    addWizardEnvRow(k, v);
                });
            }
            
            // Update UI State
            generatedData = {
                job_type: "Pipeline Job",
                job_type_reason: "Loaded historical Jenkinsfile script from active config.",
                jenkinsfile: data.jenkinsfile_content,
                workflow_explanation: "Refer to Jenkinsfile script stages for workflow execution details.",
                deployment_steps: "Refer to deploy stage script block.",
                best_practices: ["Best practices already applied inside historical Jenkinsfile script."]
            };
            
            // Update DOM Results
            document.getElementById("pipeline-placeholder").style.display = "none";
            document.getElementById("explanation-placeholder").style.display = "none";
            document.getElementById("pipeline-results").style.display = "flex";
            document.getElementById("explanation-results").style.display = "flex";
            
            document.getElementById("res-job-type").innerText = generatedData.job_type;
            document.getElementById("res-job-type-reason").innerText = generatedData.job_type_reason;
            document.getElementById("res-workflow-explanation").innerText = generatedData.workflow_explanation;
            document.getElementById("res-deployment-steps").innerText = generatedData.deployment_steps;
            
            const checklist = document.getElementById("res-best-practices");
            checklist.innerHTML = "";
            generatedData.best_practices.forEach(p => {
                const li = document.createElement("li");
                li.innerText = p;
                checklist.appendChild(li);
            });
            
            // Update active job name for monitor
            currentJobName = data.job_name;
            document.getElementById("monitor-job-name").innerText = data.job_name;
            document.getElementById("monitor-placeholder").style.display = "none";
            document.getElementById("monitor-results").style.display = "flex";
            
            // Sync resolved path preview and save session state
            updateResolvedPathPreview();
            saveStateToLocalStorage();
            
            extractAndSyncDockerFiles(data.jenkinsfile_content);
            switchTab("pipeline-tab");
            showToast(`Loaded pipeline '${jobName}' successfully.`);

            // Fetch and load last build details
            try {
                const buildResp = await fetch(`/api/jenkins/job/${jobName}/last-build`);
                if (buildResp.ok) {
                    const buildData = await buildResp.json();
                    if (buildData.build_number) {
                        currentBuildNumber = buildData.build_number;
                        document.getElementById("monitor-build-badge").innerText = `Build #${currentBuildNumber}`;
                        
                        // Load logs immediately
                        clearConsole();
                        addTerminalLine(`Loading logs for Build #${currentBuildNumber}...`, "system-msg");
                        
                        // Poll once to show current state
                        await pollStatusAndLogs(currentJobName, currentBuildNumber);
                        
                        // If it's still running, start background polling
                        const statusResp = await fetch(`/api/jenkins/status/${currentJobName}/${currentBuildNumber}`);
                        if (statusResp.ok) {
                            const stat = await statusResp.json();
                            if (stat.building) {
                                addTerminalLine(`Build #${currentBuildNumber} is currently running. Streaming console output...`, "system-msg");
                                startBuildPolling(currentJobName, currentBuildNumber);
                            }
                        }
                    } else {
                        document.getElementById("monitor-build-badge").innerText = "Build #--";
                        clearConsole();
                        addTerminalLine("Console ready. No build history found for this job.", "system-msg");
                        updateStatusUI("Idle");
                    }
                }
            } catch (buildErr) {
                console.error("Failed to fetch last build info", buildErr);
            }
        } else {
            showToast("Failed to load historical pipeline.");
        }
    } catch (e) {
        console.error(e);
        showToast("Error loading historical pipeline.");
    }
}

// Parse configurations out of Jenkinsfile string
function parseJenkinsfileConfig(jenkinsfile) {
    const config = {
        repoUrl: "",
        branch: "main",
        credentialsId: "none",
        jenkinsAgent: "built-in",
        techStack: "node",
        buildTool: "npm",
        deploymentMethod: "none",
        securityScans: [],
        deploymentPath: "",
        envVars: {}
    };

    if (!jenkinsfile) return config;

    // 1. Parse Git URL, Branch, and Credentials
    const urlMatch = jenkinsfile.match(/url:\s*['"]([^'"]+)['"]/);
    if (urlMatch) {
        config.repoUrl = urlMatch[1];
    } else {
        const gitSimpleMatch = jenkinsfile.match(/git\s+['"](https?:\/\/[^'"]+)['"]/);
        if (gitSimpleMatch) {
            config.repoUrl = gitSimpleMatch[1];
        }
    }
    
    const branchMatch = jenkinsfile.match(/branch:\s*['"]([^'"]+)['"]/);
    if (branchMatch) {
        config.branch = branchMatch[1];
    } else {
        const branchesMatch = jenkinsfile.match(/branches:\s*\[\[name:\s*['"]\*\/?([^'"]+)['"]\]\]/);
        if (branchesMatch) {
            config.branch = branchesMatch[1];
        }
    }
    
    const credsMatch = jenkinsfile.match(/credentialsId:\s*['"]([^'"]+)['"]/);
    if (credsMatch) {
        config.credentialsId = credsMatch[1];
    }

    // 2. Parse Agent Node
    const agentMatch = jenkinsfile.match(/agent\s+\{\s*label\s+['"]([^'"]+)['"]/);
    if (agentMatch) {
        config.jenkinsAgent = agentMatch[1];
    } else {
        const agentSimpleMatch = jenkinsfile.match(/agent\s+['"]([^'"]+)['"]/);
        if (agentSimpleMatch) {
            config.jenkinsAgent = agentSimpleMatch[1];
        } else if (jenkinsfile.match(/agent\s+any/)) {
            config.jenkinsAgent = "any";
        }
    }

    // 3. Parse Stack and Build Tool
    if (jenkinsfile.includes("composer install") || jenkinsfile.includes("composer.json")) {
        config.techStack = "php";
        config.buildTool = "composer";
    } else if (jenkinsfile.includes("mvn clean") || jenkinsfile.includes("pom.xml")) {
        config.techStack = "java";
        config.buildTool = "maven";
    } else if (jenkinsfile.includes("pip install") || jenkinsfile.includes("requirements.txt") || jenkinsfile.includes("poetry")) {
        config.techStack = "python";
        config.buildTool = "pip";
    } else if (jenkinsfile.includes("dotnet build") || jenkinsfile.includes("dotnet publish")) {
        config.techStack = "dotnet";
        config.buildTool = "dotnet";
    } else if (jenkinsfile.includes("npm install") || jenkinsfile.includes("yarn install") || jenkinsfile.includes("pnpm install")) {
        config.techStack = "node";
        if (jenkinsfile.includes("yarn")) config.buildTool = "yarn";
        else if (jenkinsfile.includes("pnpm")) config.buildTool = "pnpm";
        else config.buildTool = "npm";
    }

    // 4. Parse Security Scans (multi-select)
    config.securityScans = [];
    if (jenkinsfile.toLowerCase().includes("trivy image") || jenkinsfile.toLowerCase().includes("trivy ")) {
        config.securityScans.push("trivy");
    }
    if (jenkinsfile.includes("npm audit") || jenkinsfile.includes("trufflehog") || jenkinsfile.toLowerCase().includes("sast")) {
        config.securityScans.push("sast");
    }
    if (jenkinsfile.toLowerCase().includes("dast") || jenkinsfile.toLowerCase().includes("nikto") || jenkinsfile.toLowerCase().includes("zap")) {
        config.securityScans.push("dast");
    }

    // 5. Parse Deployment Method
    if (jenkinsfile.includes("pm2 restart") || jenkinsfile.includes("pm2 start")) {
        config.deploymentMethod = "pm2";
    } else if (jenkinsfile.includes("docker-compose")) {
        config.deploymentMethod = "docker-compose";
    } else if (jenkinsfile.includes("docker build") || jenkinsfile.includes("docker run") || jenkinsfile.includes("docker push")) {
        config.deploymentMethod = "docker";
    } else if (jenkinsfile.includes("ssh") || jenkinsfile.includes("scp") || jenkinsfile.includes("rsync")) {
        config.deploymentMethod = "ssh";
    } else if (jenkinsfile.includes("kubectl") || jenkinsfile.includes("helm")) {
        config.deploymentMethod = "k8s";
    } else if (jenkinsfile.includes("aws s3")) {
        config.deploymentMethod = "s3";
    }

    // 6. Parse Environment Variables
    const envBlockMatch = jenkinsfile.match(/environment\s*\{([\s\S]*?)\}/);
    if (envBlockMatch) {
        const envLines = envBlockMatch[1].split("\n");
        envLines.forEach(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("#")) return;
            const eqIdx = trimmed.indexOf("=");
            if (eqIdx !== -1) {
                const key = trimmed.substring(0, eqIdx).trim();
                let val = trimmed.substring(eqIdx + 1).trim();
                if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
                    val = val.substring(1, val.length - 1);
                }
                config.envVars[key] = val;
            }
        });
    }

    // 7. Parse Target Deployment Path
    const pathMatch = jenkinsfile.match(/dir\(\s*['"]([^'"]+)['"]\s*\)/);
    if (pathMatch) {
        config.deploymentPath = pathMatch[1];
    } else {
        const rsyncMatch = jenkinsfile.match(/rsync\s+-\w+\s+\.\/\s+([^'\s]+)/);
        if (rsyncMatch) {
            config.deploymentPath = rsyncMatch[1].replace(/\/$/, ""); // trim trailing slash
        }
    }

    return config;
}


// Handle Credentials selector changes
function handleCredentialsTypeChange() {
    const selectEl = document.getElementById("git-credentials-select");
    const pane = document.getElementById("new-credentials-pane");
    if (selectEl.value === "new") {
        pane.style.display = "flex";
    } else {
        pane.style.display = "none";
    }
}

// Save New Credentials directly to Jenkins
async function saveNewJenkinsCredentials() {
    const credsId = document.getElementById("new-creds-id").value.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    const username = document.getElementById("new-creds-username").value.trim();
    const secret = document.getElementById("new-creds-secret").value.trim();
    const repoUrl = document.getElementById("repo-url").value.trim();
    
    if (!credsId || !username || !secret) {
        showToast("Please fill in all credentials fields.");
        return;
    }
    
    try {
        const resp = await fetch("/api/jenkins/credentials", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                credentials_id: credsId,
                username: username,
                password: secret,
                repo_url: repoUrl || ""
            })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            showToast(data.message || "Credentials saved!");
            
            // Clear inputs
            document.getElementById("new-creds-id").value = "";
            document.getElementById("new-creds-username").value = "";
            document.getElementById("new-creds-secret").value = "";
            
            // Reload credentials dropdown list and auto-select the newly created credential ID
            await fetchJenkinsCredentials(credsId);
        } else {
            const err = await resp.json();
            showToast("Failed to save credentials: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Jenkins Credentials Store API unreachable.");
    }
}

// Update UI Connection badge
function updateConnectionBadge(isConfigured) {
    const badge = document.getElementById("connection-badge");
    const text = document.getElementById("badge-text");
    if (!isConfigured) {
        badge.className = "connection-badge disconnected";
        text.innerText = "Jenkins Disconnected";
    } else {
        badge.className = "connection-badge live";
        text.innerText = "Jenkins Connected";
    }
}

// Save Settings
async function saveSettings(e) {
    e.preventDefault();
    const configData = {
        gemini_api_key: document.getElementById("settings-gemini-key").value,
        jenkins_url: document.getElementById("settings-jenkins-url").value,
        jenkins_user: document.getElementById("settings-jenkins-user").value,
        jenkins_token: document.getElementById("settings-jenkins-token").value
    };
    
    try {
        const resp = await fetch("/api/config", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(configData)
        });
        
        if (resp.ok) {
            const data = await resp.json();
            updateConnectionBadge(data.is_mock);
            toggleSettingsModal(false);
            showToast("Configurations saved successfully!");
            await fetchConfig();
            await fetchJenkinsNodes();
            await fetchJenkinsCredentials();
        } else {
            const err = await resp.json();
            showToast("Failed to save settings: " + (err.detail || "Server error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Network error saving configurations.");
    }
}

// Toggle Settings Modal
function toggleSettingsModal(show) {
    const modal = document.getElementById("settings-modal");
    if (show) {
        modal.classList.add("active");
    } else {
        modal.classList.remove("active");
    }
}

// Wizard Selection Card Controller
function selectCard(element, inputId, value) {
    const group = element.getAttribute("data-group");
    const cards = document.querySelectorAll(`.select-card[data-group="${group}"]`);
    cards.forEach(c => c.classList.remove("active"));
    
    element.classList.add("active");
    
    const input = document.getElementById(inputId);
    input.value = value;
    
    if (group === "stack") {
        handleStackChange(value);
    } else if (group === "deploy") {
        handleDeployChange(value);
    }
}

// Handle Smart Wizard rules based on stack change
function handleStackChange(stackValue) {
    const buildToolInput = document.getElementById("build-tool");
    const composerCard = document.querySelector('.select-card[data-value="composer"]');
    const npmCard = document.querySelector('.select-card[data-value="npm"]');
    const yarnCard = document.querySelector('.select-card[data-value="yarn"]');
    const pnpmCard = document.querySelector('.select-card[data-value="pnpm"]');
    
    // Auto-sync default container port per stack
    const dockerPortInput = document.getElementById("docker-expose-port-results");
    if (dockerPortInput) {
        if (stackValue === "Laravel" || stackValue === "PHP") {
            dockerPortInput.value = "80";
        } else if (stackValue === "Node.js" || stackValue === "React" || stackValue === "Next.js" || stackValue === "Express") {
            dockerPortInput.value = "3000";
        } else if (stackValue === "Python" || stackValue === "FastAPI" || stackValue === "Django") {
            dockerPortInput.value = "8000";
        } else if (stackValue === "Java" || stackValue === "Spring Boot") {
            dockerPortInput.value = "8080";
        } else if (stackValue === "Go") {
            dockerPortInput.value = "8080";
        }
    }
    
    if (stackValue === "Laravel") {
        composerCard.classList.remove("disabled");
        selectCard(composerCard, "build-tool", "composer");
        
        npmCard.classList.add("disabled");
        yarnCard.classList.add("disabled");
        pnpmCard.classList.add("disabled");
    } else {
        composerCard.classList.add("disabled");
        
        npmCard.classList.remove("disabled");
        yarnCard.classList.remove("disabled");
        pnpmCard.classList.remove("disabled");
        
        if (buildToolInput.value === "composer" || !buildToolInput.value) {
            selectCard(npmCard, "build-tool", "npm");
        }
    }
}

// Handle Smart Wizard rules based on deployment method
function handleDeployChange(deployValue) {
    const envContainer = document.getElementById("deployment-env-container");
    const pathContainer = document.getElementById("deployment-path-container");
    const customContainer = document.getElementById("custom-path-input-container");
    
    // Show path selection dropdown for all deployment methods except No Deployment
    if (deployValue !== "No Deployment" && deployValue) {
        if (envContainer) envContainer.style.display = "flex";
        if (pathContainer) pathContainer.style.display = "flex";
        handleDeployPathSelectChange();
    } else {
        if (envContainer) envContainer.style.display = "none";
        if (pathContainer) pathContainer.style.display = "none";
        if (customContainer) customContainer.style.display = "none";
        const preview = document.getElementById("resolved-path-preview");
        if (preview) preview.style.display = "none";
    }
}

// Handle changes in the deployment path dropdown (show/hide custom path input field)
function handleDeployPathSelectChange() {
    const selectEl = document.getElementById("deployment-path-select");
    const customContainer = document.getElementById("custom-path-input-container");
    
    if (selectEl.value === "custom") {
        customContainer.style.display = "flex";
    } else {
        customContainer.style.display = "none";
    }
    
    updateResolvedPathPreview();
}



// Wizard Step Navigation
function nextStep(step) {
    if (step === 2) {
        const name = document.getElementById("project-name").value.trim();
        const repo = document.getElementById("repo-url").value.trim();
        if (!name || !repo) {
            showToast("Please fill in all required fields.");
            return;
        }
        
        // Ensure credentials are saved or public clone is designated
        const credsVal = document.getElementById("git-credentials-select").value;
        if (credsVal === "new") {
            showToast("Please save your new credentials first, or choose public checkout.");
            return;
        }
    } else if (step === 3) {
        const stack = document.getElementById("tech-stack").value;
        const tool = document.getElementById("build-tool").value;
        if (!stack || !tool) {
            showToast("Please select your Technology Stack and Build Tool.");
            return;
        }
    }
    
    document.getElementById(`step-pane-${currentStep}`).classList.remove("active");
    document.getElementById(`step-pane-${step}`).classList.add("active");
    
    const currentIndicator = document.querySelector(`.step-indicator[data-step="${currentStep}"]`);
    currentIndicator.classList.remove("active");
    currentIndicator.classList.add("completed");
    
    const nextIndicator = document.querySelector(`.step-indicator[data-step="${step}"]`);
    nextIndicator.classList.add("active");
    
    currentStep = step;
    saveStateToLocalStorage();
}

function prevStep(step) {
    document.getElementById(`step-pane-${currentStep}`).classList.remove("active");
    document.getElementById(`step-pane-${step}`).classList.add("active");
    
    const currentIndicator = document.querySelector(`.step-indicator[data-step="${currentStep}"]`);
    currentIndicator.classList.remove("active");
    
    const prevIndicator = document.querySelector(`.step-indicator[data-step="${step}"]`);
    prevIndicator.classList.remove("completed");
    prevIndicator.classList.add("active");
    
    currentStep = step;
    saveStateToLocalStorage();
}

// Tab Switching
function switchTab(tabId) {
    const tabs = document.querySelectorAll(".tab-btn");
    tabs.forEach(t => t.classList.remove("active"));
    
    const panes = document.querySelectorAll(".tab-pane");
    panes.forEach(p => p.classList.remove("active"));
    
    const activeTabBtn = document.querySelector(`.tab-btn[data-tab="${tabId}"]`);
    if (activeTabBtn) activeTabBtn.classList.add("active");
    
    const activePane = document.getElementById(tabId);
    if (activePane) activePane.classList.add("active");
    
    currentTab = tabId;
    
    if (tabId === "env-tab") {
        loadEnvInTab();
    }
    
    if (tabId === "security-tab") {
        const securityTabBadge = document.getElementById("security-tab-badge");
        if (securityTabBadge) securityTabBadge.style.display = "none";
    }
    
    saveStateToLocalStorage();
}

// Call API to generate pipeline using Gemini
async function generatePipeline() {
    const rawProjectName = document.getElementById("project-name").value.trim();
    const repoUrl = document.getElementById("repo-url").value.trim();
    const branch = document.getElementById("git-branch").value.trim();
    const techStack = document.getElementById("tech-stack").value;
    const buildTool = document.getElementById("build-tool").value;
    const deploymentMethod = document.getElementById("deployment-method").value;
    const jenkinsAgent = document.getElementById("jenkins-agent").value;
    const publishRegistry = document.getElementById("publish-registry").checked;
    const securityScans = [];
    if (document.getElementById("sec-trivy")?.checked) securityScans.push("trivy");
    if (document.getElementById("sec-sast")?.checked) securityScans.push("sast");
    if (document.getElementById("sec-dast")?.checked) securityScans.push("dast");
    
    // Credentials selection
    const credsSelectVal = document.getElementById("git-credentials-select").value;
    const credentialsId = (credsSelectVal === "none" || credsSelectVal === "new") ? null : credsSelectVal;
    
    // Resolve Deployment Path
    let deploymentPath = null;
    if (deploymentMethod !== "No Deployment") {
        updateResolvedPathPreview();
        deploymentPath = window.resolvedDeploymentPath;
        if (document.getElementById("deployment-path-select").value === "custom" && !document.getElementById("custom-deployment-path").value.trim()) {
            showToast("Please specify your custom deployment path.");
            return;
        }
    }
    
    if (!rawProjectName || !repoUrl || !techStack || !buildTool || !deploymentMethod) {
        showToast("Incomplete configurations. Complete all steps.");
        return;
    }
    
    const envVal = document.getElementById("deployment-env")?.value || "";
    const projectName = getSuffixedJobName(rawProjectName, deploymentMethod, envVal);
    
    const payload = {
        project_name: projectName,
        repo_url: repoUrl,
        branch: branch || "main",
        tech_stack: techStack,
        build_tool: buildTool,
        deployment_method: deploymentMethod,
        jenkins_agent: jenkinsAgent,
        publish_registry: publishRegistry,
        credentials_id: credentialsId,
        deployment_path: deploymentPath,
        deployment_env: deploymentMethod !== "No Deployment" ? document.getElementById("deployment-env").value : null,
        env_vars: collectEnvVars(),
        security_scans: securityScans,
        webhook_url: document.getElementById("webhook-url")?.value || null,
        enable_autofix: document.getElementById("enable-autofix")?.checked || false
    };


    
    // Show loading
    const generateBtn = document.getElementById("generate-btn");
    const originalText = generateBtn.innerHTML;
    generateBtn.disabled = true;
    generateBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Synthesizing...`;
    lucide.createIcons();
    
    try {
        const resp = await fetch("/api/generate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });
        
        if (resp.ok) {
            generatedData = await resp.json();
            displayPipelineResults();
            showToast("Pipeline generated successfully!");
        } else {
            const err = await resp.json();
            showToast("Generation failed: " + (err.detail || "Server error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Connection to generation backend failed.");
    } finally {
        generateBtn.disabled = false;
        generateBtn.innerHTML = originalText;
        lucide.createIcons();
    }
}

// Display Generated Results
function displayPipelineResults() {
    if (!generatedData) return;
    
    document.getElementById("pipeline-placeholder").style.display = "none";
    document.getElementById("explanation-placeholder").style.display = "none";
    
    document.getElementById("pipeline-results").style.display = "flex";
    document.getElementById("explanation-results").style.display = "flex";
    
    document.getElementById("res-job-type").innerText = generatedData.job_type;
    
    const editor = document.getElementById("jenkinsfile-editor");
    editor.value = generatedData.jenkinsfile;
    
    updateEditorHighlight();
    
    document.getElementById("res-job-type-reason").innerText = generatedData.job_type_reason;
    document.getElementById("res-workflow-explanation").innerText = generatedData.workflow_explanation;
    document.getElementById("res-deployment-steps").innerText = generatedData.deployment_steps;
    
    const checklist = document.getElementById("res-best-practices");
    checklist.innerHTML = "";
    generatedData.best_practices.forEach(p => {
        const li = document.createElement("li");
        li.innerText = p;
        checklist.appendChild(li);
    });
    
    extractAndSyncDockerFiles(generatedData.jenkinsfile);
    switchTab("pipeline-tab");
}

// Synchronize Highlight Pre block with Textarea
function updateEditorHighlight() {
    const editor = document.getElementById("jenkinsfile-editor");
    const code = document.getElementById("jenkinsfile-code");
    
    let text = editor.value;
    code.textContent = text;
    Prism.highlightElement(code);
}

// Copy Code
function copyJenkinsfile() {
    const code = document.getElementById("jenkinsfile-editor").value;
    navigator.clipboard.writeText(code).then(() => {
        showToast("Copied to clipboard!");
    }).catch(err => {
        showToast("Failed to copy text.");
    });
}

// Create Job on Jenkins
async function publishToJenkins(bypassConfirm = false) {
    const rawProjectName = document.getElementById("project-name").value;
    const deployMethod = document.getElementById("deployment-method")?.value || "";
    const envVal = document.getElementById("deployment-env")?.value || "";
    const jobName = getSuffixedJobName(rawProjectName, deployMethod, envVal);
    const jenkinsfile = document.getElementById("jenkinsfile-editor").value;
    
    const publishBtn = document.getElementById("direct-create-pipeline-btn") || document.getElementById("direct-create-top-btn") || document.getElementById("publish-btn") || document.getElementById("save-docker-btn");
    const originalText = publishBtn ? publishBtn.innerHTML : "";
    
    const selectEl = document.getElementById("pipeline-history-select");
    const exists = selectEl ? Array.from(selectEl.options).some(opt => opt.value === jobName) : false;
    
    if (exists && !bypassConfirm) {
        const confirmOverwrite = confirm(`A job with the name '${jobName}' already exists in Jenkins. Do you want to OVERWRITE the existing job with this new script?\n\nClick Cancel if you want to abort and rename your project.`);
        if (!confirmOverwrite) {
            return;
        }
    }
    
    if (publishBtn) {
        publishBtn.disabled = true;
        publishBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Creating...`;
        if (window.lucide) window.lucide.createIcons();
    }
    
    try {
        const resp = await fetch("/api/jenkins/create-job", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                job_name: jobName,
                jenkinsfile_content: jenkinsfile
            })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            showToast(data.message || "Job published!");
            
            currentJobName = jobName;
            
            // Reload historical list dropdown
            await refreshPipelineHistory();

            
            document.getElementById("monitor-job-name").innerText = jobName;
            document.getElementById("monitor-placeholder").style.display = "none";
            document.getElementById("monitor-results").style.display = "flex";
            
            const mockInfo = await fetch("/api/config").then(r => r.json());
            const failToggle = document.getElementById("mock-fail-container");
            if (mockInfo.is_mock) {
                failToggle.style.display = "flex";
            } else {
                failToggle.style.display = "none";
            }
            
            switchTab("monitor-tab");
        } else {
            const err = await resp.json();
            showToast("Failed to create job: " + (err.detail || "Server error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Jenkins API unreachable.");
    } finally {
        if (publishBtn) {
            publishBtn.disabled = false;
            publishBtn.innerHTML = originalText;
            if (window.lucide) window.lucide.createIcons();
        }
    }
}

// Trigger Build on Jenkins
async function triggerJenkinsBuild() {
    if (!currentJobName) return;
    
    const failSimulation = document.getElementById("fail-simulation") ? document.getElementById("fail-simulation").checked : false;
    const triggerBtn = document.getElementById("trigger-build-btn");
    
    triggerBtn.disabled = true;
    triggerBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Starting...`;
    lucide.createIcons();
    
    clearConsole();
    addTerminalLine("Initiating request to Jenkins to run pipeline...", "system-msg");
    
    document.getElementById("ai-diagnostic-report").style.display = "none";
    document.querySelector(".monitor-details-grid")?.classList.remove("has-diagnostic");
    
    try {
        const resp = await fetch("/api/jenkins/trigger", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                job_name: currentJobName,
                fail_simulation: failSimulation
            })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            currentBuildNumber = data.build_number;
            document.getElementById("monitor-build-badge").innerText = `Build #${currentBuildNumber}`;
            
            showToast("Build triggered successfully!");
            addTerminalLine(`Build #${currentBuildNumber} added to queue. waiting to execute...`, "system-msg");
            
            startBuildPolling(currentJobName, currentBuildNumber);
        } else {
            const err = await resp.json();
            showToast("Failed to start build: " + (err.detail || "Error"));
            addTerminalLine("Trigger failure: " + (err.detail || "Unknown error"), "error-msg");
            triggerBtn.disabled = false;
            triggerBtn.innerHTML = `<i data-lucide="play"></i> Trigger Build`;
            lucide.createIcons();
        }
    } catch (e) {
        console.error(e);
        showToast("Error triggering build.");
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = `<i data-lucide="play"></i> Trigger Build`;
        lucide.createIcons();
    }
}

// Polling Controller
function startBuildPolling(jobName, buildNumber, startDuration = 0) {
    if (isPolling) stopBuildPolling();
    
    isPolling = true;
    isDiagnosingFailure = false;
    
    const triggerBtn = document.getElementById("trigger-build-btn");
    if (triggerBtn) {
        triggerBtn.disabled = true;
        triggerBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Building...`;
        if (window.lucide) window.lucide.createIcons();
    }
    
    const abortBtn = document.getElementById("abort-build-btn");
    if (abortBtn) {
        abortBtn.style.display = "inline-flex";
    }
    
    const activeScript = document.getElementById("jenkinsfile-editor")?.value || "";
    updatePipelineStagesTrack(activeScript);
    
    buildDurationSeconds = startDuration;
    document.getElementById("build-duration").innerText = `${buildDurationSeconds}s`;
    durationInterval = setInterval(() => {
        buildDurationSeconds++;
        document.getElementById("build-duration").innerText = `${buildDurationSeconds}s`;
        saveStateToLocalStorage();
    }, 1000);
    
    // Use recursive setTimeout instead of setInterval to avoid stacking async calls
    isPolling = true;
    const scheduleNextPoll = async () => {
        if (!isPolling) return;
        await pollStatusAndLogs(jobName, buildNumber);
        if (isPolling) {
            pollingInterval = setTimeout(scheduleNextPoll, 1500);
        }
    };
    pollingInterval = setTimeout(scheduleNextPoll, 1500);
}

function stopBuildPolling() {
    isPolling = false;
    if (pollingInterval) {
        clearTimeout(pollingInterval);
        pollingInterval = null;
    }
    if (durationInterval) {
        clearInterval(durationInterval);
        durationInterval = null;
    }
    
    const triggerBtn = document.getElementById("trigger-build-btn");
    if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = `<i data-lucide="play"></i> Trigger Build`;
    }
    
    const abortBtn = document.getElementById("abort-build-btn");
    if (abortBtn) {
        abortBtn.style.display = "none";
    }
    
    if (window.lucide) window.lucide.createIcons();
}

// Delete Job confirmation & action
async function confirmDeleteJob() {
    const targetJob = currentJobName || document.getElementById("pipeline-history-select")?.value;
    if (!targetJob) {
        showToast("No job loaded or selected to delete.");
        return;
    }
    
    if (!confirm(`Are you sure you want to delete job '${targetJob}' from Jenkins?\nThis action cannot be undone.`)) {
        return;
    }
    
    showToast(`Deleting job '${targetJob}'...`);
    try {
        const resp = await fetch(`/api/jenkins/job/${targetJob}`, {
            method: "DELETE"
        });
        
        if (resp.ok) {
            showToast(`Job '${targetJob}' deleted successfully!`);
            addTerminalLine(`\n[System] Job '${targetJob}' was deleted from Jenkins.`, "system-msg");
            
            // Reset Wizard and active state
            resetWizardInputs();
            currentJobName = null;
            currentBuildNumber = null;
            stopBuildPolling();
            
            // Refresh history select list
            await refreshPipelineHistory();
            saveStateToLocalStorage();
        } else {
            const err = await resp.json();
            showToast("Failed to delete job: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Error communicating with delete endpoint.");
    }
}

// Abort ongoing Jenkins build
async function abortJenkinsBuild() {
    if (!currentJobName || !currentBuildNumber) {
        showToast("No active build running to abort.");
        return;
    }
    
    const abortBtn = document.getElementById("abort-build-btn");
    if (abortBtn) {
        abortBtn.disabled = true;
        abortBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Aborting...`;
        if (window.lucide) window.lucide.createIcons();
    }
    
    showToast(`Aborting build #${currentBuildNumber}...`);
    try {
        const resp = await fetch(`/api/jenkins/abort/${currentJobName}/${currentBuildNumber}`, {
            method: "POST"
        });
        
        if (resp.ok) {
            showToast(`Build #${currentBuildNumber} aborted.`);
            addTerminalLine(`\n[System] Build #${currentBuildNumber} was aborted by user.`, "error-msg");
            
            // Stop polling and update UI status badge
            stopBuildPolling();
            const badge = document.getElementById("build-status-text");
            if (badge) {
                badge.className = "status-val failed";
                badge.innerText = "ABORTED";
            }
        } else {
            const err = await resp.json();
            showToast("Failed to abort build: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Error communicating with abort endpoint.");
    } finally {
        if (abortBtn) {
            abortBtn.disabled = false;
            abortBtn.innerHTML = `<i data-lucide="square" style="width: 13px; height: 13px; fill: white;"></i> Abort Build`;
            if (window.lucide) window.lucide.createIcons();
        }
    }
}

async function pollStatusAndLogs(jobName, buildNumber) {
    try {
        const logsResp = await fetch(`/api/jenkins/logs/${jobName}/${buildNumber}`);
        if (logsResp.ok) {
            const logData = await logsResp.json();
            renderLogs(logData.logs);
        }
        
        const statusResp = await fetch(`/api/jenkins/status/${jobName}/${buildNumber}`);
        if (statusResp.ok) {
            const stat = await statusResp.json();
            updateStatusUI(stat.result);
            
            // Ensure stages are populated in the visualizer track
            const track = document.getElementById("pipeline-stages-track");
            const container = document.getElementById("pipeline-visualizer-card");
            if (track && container && (!track.children || track.children.length === 0)) {
                const activeScript = document.getElementById("jenkinsfile-editor")?.value || "";
                updatePipelineStagesTrack(activeScript);
            }
            
            // Scan logs for active stage
            if (logsResp.ok) {
                const logsText = document.getElementById("terminal-body").innerText;
                scanLogsForStages(logsText, stat.result);
            }
            
            if (!stat.building) {
                stopBuildPolling();
                
                if (stat.result === "SUCCESS") {
                    renderSuccessAICopilot(jobName, buildNumber);
                } else if (stat.result === "FAILED" && !isDiagnosingFailure) {
                    isDiagnosingFailure = true;
                    addTerminalLine("\nBuild completed with failure. Running AI Failure analysis...", "system-msg");
                    try {
                        const logsText = await fetch(`/api/jenkins/logs/${jobName}/${buildNumber}`).then(r => r.json()).then(d => d.logs);
                        const activeScript = document.getElementById("jenkinsfile-editor").value;
                        const diagData = await runFailureDiagnosis(logsText, activeScript);
                        
                        // Check if auto-fix is enabled
                        const autoFixEnabled = document.getElementById("enable-autofix")?.checked;
                        if (autoFixEnabled && diagData && diagData.fixed_jenkinsfile && diagData.fixed_jenkinsfile.trim()) {
                            window.autoFixRetries = window.autoFixRetries || {};
                            const attempts = window.autoFixRetries[jobName] || 0;
                            if (attempts < 2) {
                                window.autoFixRetries[jobName] = attempts + 1;
                                addTerminalLine(`\n[Self-Healing] AI proposed a pipeline fix!`, "system-msg");
                                addTerminalLine(`[Self-Healing] Applying fix and retrying build (Attempt ${attempts + 1}/2)...`, "system-msg");
                                
                                // Update editors
                                const editor = document.getElementById("jenkinsfile-editor");
                                if (editor) {
                                    editor.value = diagData.fixed_jenkinsfile;
                                    if (window.updateEditorHighlight) window.updateEditorHighlight();
                                }
                                
                                // Save & trigger new build
                                const saveResp = await fetch("/api/jenkins/create-job", {
                                    method: "POST",
                                    headers: { "Content-Type": "application/json" },
                                    body: JSON.stringify({
                                        job_name: jobName,
                                        jenkinsfile_content: diagData.fixed_jenkinsfile
                                    })
                                });
                                
                                if (saveResp.ok) {
                                    const triggerResp = await fetch("/api/jenkins/trigger", {
                                        method: "POST",
                                        headers: { "Content-Type": "application/json" },
                                        body: JSON.stringify({ job_name: jobName })
                                    });
                                    if (triggerResp.ok) {
                                        const trigData = await triggerResp.json();
                                        const newBuildNum = trigData.build_number;
                                        addTerminalLine(`[Self-Healing] Build #${newBuildNum} triggered successfully. Restarting monitor...`, "success-msg");
                                        
                                        // Update state
                                        currentBuildNumber = newBuildNum;
                                        saveStateToLocalStorage();
                                        
                                        // Wait 3 seconds and restart polling
                                        setTimeout(() => {
                                            startBuildPolling(jobName, newBuildNum);
                                        }, 3000);
                                    } else {
                                        addTerminalLine("[Self-Healing] Failed to trigger retry build.", "error-msg");
                                    }
                                } else {
                                    addTerminalLine("[Self-Healing] Failed to update job with AI fix.", "error-msg");
                                }
                            } else {
                                addTerminalLine(`\n[Self-Healing] Maximum auto-fix retries (2) reached for this job. Manual intervention required.`, "error-msg");
                            }
                        }
                    } catch (diagErr) {
                        console.error("Diagnosis error", diagErr);
                    } finally {
                        isDiagnosingFailure = false;
                    }
                } else if (stat.result === "SUCCESS") {
                    addTerminalLine("\nBuild completed successfully! Build artifact ready.", "success-msg");
                    // Clear retries on success
                    if (window.autoFixRetries) {
                        window.autoFixRetries[jobName] = 0;
                    }
                }
            }
        }
    } catch (e) {
        console.error("Polling error", e);
    }
}

// Update visual status indicators
function updateStatusUI(status) {
    const textEl = document.getElementById("build-status-text");
    textEl.className = `status-val ${status.toLowerCase()}`;
    textEl.innerText = status;
    
    // Sync to header badge
    updateGlobalBuildBadge(status, currentBuildNumber);
}

// Helper to clean Jenkins base64 annotations and ANSI escape codes
function cleanJenkinsConsoleNotes(text) {
    if (!text) return "";
    // Remove base64 console notes (ha:////...) and preceding ANSI markers
    let cleaned = text.replace(/(?:\x1b\[8m|@\[8m)?ha:\/\/\/\/[A-Za-z0-9+/=]+/g, "");
    // Remove ANSI escape sequences (like \x1b[8m, \x1b[0m, etc.)
    cleaned = cleaned.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
    // Remove leftover @[8m annotation brackets
    cleaned = cleaned.replace(/@\[8m/g, "");
    return cleaned;
}

// Render logs into terminal
function renderLogs(logsText) {
    const terminal = document.getElementById("terminal-body");
    terminal.innerHTML = "";
    
    const cleanedText = cleanJenkinsConsoleNotes(logsText);
    rawLogText = cleanedText || "";
    
    // Parse security audit reports dynamically
    parseAndDisplaySecurityAudit(rawLogText);
    
    if (!rawLogText) {
        terminal.innerHTML = `<div class="terminal-line system-msg">No logs available yet...</div>`;
        return;
    }
    
    const showFull = document.getElementById("toggle-full-logs")?.checked || false;
    const lines = rawLogText.split("\n");
    let hiddenCount = 0;
    
    lines.forEach(l => {
        if (!showFull && !isImportantLogLine(l)) {
            hiddenCount++;
            return;
        }
        
        const div = document.createElement("div");
        div.className = "terminal-line";
        
        if (l.includes("ERROR:") || l.includes("failed") || l.includes("ERR!") || l.includes("ReferenceError:") || l.includes("Finished: FAILURE")) {
            div.classList.add("error-msg");
        } else if (l.includes("SUCCESS") || l.includes("Successfully built") || l.includes("Finished: SUCCESS")) {
            div.classList.add("success-msg");
        } else if (l.includes("[Pipeline] stage:") || l.includes("[Jenkins]") || l.includes("[Pipeline] Start Pipeline")) {
            div.classList.add("system-msg");
        }
        
        div.textContent = l;
        terminal.appendChild(div);
    });
    
    if (!showFull && hiddenCount > 0) {
        const div = document.createElement("div");
        div.className = "terminal-line system-msg";
        div.style = "border-top: 1px dashed rgba(255,255,255,0.05); padding-top: 0.25rem; font-style: italic; color: var(--text-muted); opacity: 0.8;";
        div.textContent = `... [AI Filtered: ${hiddenCount} verbose lines hidden. Enable "Show Full Logs" to view entire trace.]`;
        terminal.appendChild(div);
    }
    
    terminal.scrollTop = terminal.scrollHeight;
    saveStateToLocalStorage();
}

function handleLogToggleChange() {
    renderLogs(rawLogText);
}

function isImportantLogLine(line) {
    const l = line.trim();
    if (!l) return false;
    
    // Stage switches
    if (l.includes("[Pipeline] stage") || l.includes("Entering stage") || l.includes("[Pipeline] Start Pipeline")) return true;
    
    // Commands runned
    if (l.startsWith("+ ") || l.includes("[Pipeline] sh") || l.includes("[Pipeline] bat") || l.includes("[Pipeline] powershell")) return true;
    
    // Deployment indicator & PM2 details
    if (l.includes("Successfully built") || l.includes("Successfully tagged") || l.includes("docker run") || l.includes("pm2 restart") || l.includes("pm2 start") || l.includes("npm run") || l.includes("composer install") || l.includes("php artisan")) return true;
    
    // Final build result
    if (l.includes("Finished: SUCCESS") || l.includes("Finished: FAILURE") || l.includes("Finished: ABORTED")) return true;
    
    // Errors and warnings
    if (l.includes("ERROR:") || l.includes("ERR!") || l.includes("ReferenceError:") || l.includes("Compilation failed") || l.includes("unexpected token")) return true;
    
    return false;
}

// Run Gemini Diagnosis
async function runFailureDiagnosis(consoleLogs, jenkinsfile) {
    try {
        const resp = await fetch("/api/jenkins/analyze-failure", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ 
                console_log: consoleLogs,
                jenkinsfile: jenkinsfile || "",
                deep_fix: true
            })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            
            // Clear previous failure chat
            diagChatHistory = [];
            const diagMessages = document.getElementById("diag-chat-messages");
            if (diagMessages) {
                diagMessages.innerHTML = `
                    <div class="chat-message ai">
                        <div class="message-bubble" style="padding: 0.5rem 0.75rem; font-size: 0.75rem;">
                            How can I help you fix this? Ask me to explain the error or type: "Remove DB migration step" to rewrite the pipeline.
                        </div>
                    </div>
                `;
            }
            
            document.getElementById("diag-reason").innerText = data.failure_reason;
            document.getElementById("diag-failed-stage").innerText = data.failed_stage;
            document.getElementById("diag-snippet").innerText = data.relevant_log_snippet;
            
            const stepsList = document.getElementById("diag-suggestions");
            stepsList.innerHTML = "";
            data.suggestions.forEach(s => {
                const li = document.createElement("li");
                li.innerText = s;
                stepsList.appendChild(li);
            });
            
            // Proposed AI Fix Handling
            const fixContainer = document.getElementById("diag-fix-container");
            const fixedEditor = document.getElementById("diag-fixed-editor");
            const fixedCode = document.getElementById("diag-fixed-code");
            
            if (data.fixed_jenkinsfile && data.fixed_jenkinsfile.trim()) {
                fixedEditor.value = data.fixed_jenkinsfile;
                fixedCode.textContent = data.fixed_jenkinsfile;
                Prism.highlightElement(fixedCode);
                fixContainer.style.display = "block";
            } else {
                fixContainer.style.display = "none";
            }
            
            document.getElementById("ai-diagnostic-report").style.display = "block";
            document.querySelector(".monitor-details-grid")?.classList.add("has-diagnostic");
            const container = document.querySelector(".tab-content-container");
            if (container) container.scrollTop = 0;
            
            const retryBtn = document.getElementById("retry-diagnosis-btn");
            if (retryBtn) retryBtn.style.display = "none";
            
            showToast("AI Failure diagnosis complete!");
            return data;
        } else {
            const errDetail = await resp.json().then(d => d.detail || "AI Diagnosis error").catch(() => "Server error");
            addTerminalLine(`[AI Failure Diagnosis Error] ${errDetail}`, "error-msg");
            showToast("AI log diagnostics failed.");
            
            const retryBtn = document.getElementById("retry-diagnosis-btn");
            if (retryBtn) retryBtn.style.display = "inline-flex";
            return null;
        }
    } catch (e) {
        console.error(e);
        addTerminalLine(`[AI Failure Diagnosis Error] ${e.message}`, "error-msg");
        showToast("Error communicating with diagnosis endpoint.");
        
        const retryBtn = document.getElementById("retry-diagnosis-btn");
        if (retryBtn) retryBtn.style.display = "inline-flex";
        return null;
    }
}

function renderSuccessAICopilot(jobName, buildNumber) {
    if (jobName) currentJobName = jobName;
    if (buildNumber) currentBuildNumber = buildNumber;
    
    const aiCard = document.getElementById("ai-diagnostic-report");
    if (!aiCard) return;
    
    // Display AI card
    aiCard.style.display = "block";
    document.querySelector(".monitor-details-grid")?.classList.add("has-diagnostic");
    
    // Header styling
    const header = aiCard.querySelector(".diagnostic-header");
    if (header) {
        header.innerHTML = `
            <i data-lucide="sparkles" class="alert-icon" style="color: #10b981; filter: drop-shadow(0 0 8px rgba(16, 185, 129, 0.4));"></i>
            <h4 style="color: #10b981; font-weight: 700;">AI DevOps Assistant (Pipeline Succeeded)</h4>
        `;
    }
    
    // Root cause section
    const reasonEl = document.getElementById("diag-reason");
    if (reasonEl) {
        reasonEl.innerText = `🟢 Build #${currentBuildNumber || 1} for job '${currentJobName || "Job"}' completed successfully! All pipeline stages executed clean without errors.`;
    }
    
    // Failed stage section -> Status
    const stageEl = document.getElementById("diag-failed-stage");
    if (stageEl) {
        stageEl.className = "badge success-badge";
        stageEl.innerText = "SUCCESS";
        stageEl.style.background = "rgba(16, 185, 129, 0.15)";
        stageEl.style.color = "#10b981";
        stageEl.style.border = "1px solid rgba(16, 185, 129, 0.3)";
    }
    
    // Snippet code -> hide error snippet section
    const snippetCode = document.getElementById("diag-snippet");
    if (snippetCode) {
        const pre = snippetCode.closest(".diag-section");
        if (pre) pre.style.display = "none";
    }
    
    // Suggestions list
    const stepsList = document.getElementById("diag-suggestions");
    if (stepsList) {
        stepsList.innerHTML = `
            <li style="display: flex; align-items: center; gap: 0.5rem;"><i data-lucide="check-circle-2" style="color: #10b981; width: 14px; height: 14px;"></i> Source code checked out cleanly</li>
            <li style="display: flex; align-items: center; gap: 0.5rem;"><i data-lucide="check-circle-2" style="color: #10b981; width: 14px; height: 14px;"></i> Docker container built & deployed to host</li>
            <li style="display: flex; align-items: center; gap: 0.5rem;"><i data-lucide="check-circle-2" style="color: #10b981; width: 14px; height: 14px;"></i> Environment configuration (.env) injected</li>
        `;
    }
    
    // Auto fix section -> hide
    const autoFixSection = document.getElementById("diag-auto-fix-btn")?.closest(".diag-section");
    if (autoFixSection) autoFixSection.style.display = "none";
    const fixContainer = document.getElementById("diag-fix-container");
    if (fixContainer) fixContainer.style.display = "none";
    
    // Update Chat section title and description
    const chatContainerSection = document.getElementById("diag-chat-container");
    if (chatContainerSection) {
        chatContainerSection.style.display = "flex";
        const titleH5 = chatContainerSection.querySelector("h5");
        if (titleH5) titleH5.innerHTML = `<i data-lucide="sparkles" style="color: #10b981;"></i> Chat with AI DevOps Copilot`;
        const helpP = chatContainerSection.querySelector(".help-text");
        if (helpP) helpP.innerText = "Ask questions about this build, request pipeline optimizations, or add new stages:";
    }
    
    // Reset and initialize chat history for AI Copilot
    diagChatHistory = [
        { role: "model", content: `🟢 **Build #${currentBuildNumber || 1} Succeeded!**\nI'm your AI DevOps Copilot. Ask me how to optimize this pipeline, add new stages (e.g. DAST, SAST, Slack alerts), or explain any part of the execution!` }
    ];
    
    const chatContainer = document.getElementById("diag-chat-messages");
    if (chatContainer) {
        chatContainer.innerHTML = `
            <div class="chat-message ai">
                <div class="message-bubble" style="padding: 0.5rem 0.75rem; font-size: 0.75rem; background: rgba(16, 185, 129, 0.1); border: 1px solid rgba(16, 185, 129, 0.2); color: var(--text-main);">
                    🟢 <strong>Build #${currentBuildNumber || 1} Succeeded!</strong><br>
                    I'm your AI DevOps Copilot. Ask me how to optimize this pipeline, add new stages (e.g. DAST, SAST, Slack alerts), or explain any part of the execution!
                </div>
            </div>
        `;
    }
    
    if (window.lucide) window.lucide.createIcons();
}

function toggleAICopilotCard() {
    const aiCard = document.getElementById("ai-diagnostic-report");
    if (!aiCard) return;
    
    if (aiCard.style.display === "none" || !aiCard.style.display) {
        const reasonEl = document.getElementById("diag-reason");
        if (!reasonEl || !reasonEl.innerText.trim()) {
            renderSuccessAICopilot(currentJobName || "Job", currentBuildNumber || 1);
        } else {
            aiCard.style.display = "block";
            document.querySelector(".monitor-details-grid")?.classList.add("has-diagnostic");
        }
        showToast("AI DevOps Assistant Chat opened!");
    } else {
        aiCard.style.display = "none";
        document.querySelector(".monitor-details-grid")?.classList.remove("has-diagnostic");
    }
    if (window.lucide) window.lucide.createIcons();
}

async function requestDeepAutoFix() {
    const deepBtn = document.getElementById("deep-fix-btn");
    let originalHtml = "";
    if (deepBtn) {
        originalHtml = deepBtn.innerHTML;
        deepBtn.disabled = true;
        deepBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon" style="width: 13px; height: 13px;"></i> Hardening Pipeline...`;
        if (window.lucide) lucide.createIcons();
    }
    
    const isDryRunError = !!lastDryRunError;
    const errorText = isDryRunError ? lastDryRunError : rawLogText;
    
    showToast(isDryRunError ? "Running Deep Auto-Fix for dry-run validation error..." : "Running Deep Auto-Fix & Multi-Stage Hardening...");
    addTerminalLine(isDryRunError ? `\n[AI Deep Fix] Fixing dry-run validation error:\n${lastDryRunError}` : "\n[AI Deep Fix] Performing holistic audit across all pipeline stages to harden downstream execution...", "system-msg");
    
    try {
        const activeScript = document.getElementById("jenkinsfile-editor").value;
        const resp = await fetch("/api/jenkins/analyze-failure", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ 
                console_log: errorText,
                jenkinsfile: activeScript || "",
                deep_fix: true
            })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            if (data.fixed_jenkinsfile && data.fixed_jenkinsfile.trim()) {
                const fixedEditor = document.getElementById("diag-fixed-editor");
                const fixedCode = document.getElementById("diag-fixed-code");
                const fixContainer = document.getElementById("diag-fix-container");
                
                fixedEditor.value = data.fixed_jenkinsfile;
                fixedCode.textContent = data.fixed_jenkinsfile;
                Prism.highlightElement(fixedCode);
                fixContainer.style.display = "block";
                
                // Automatically scroll down to the Proposed AI Fix panel and highlight the apply button
                setTimeout(() => {
                    fixContainer.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }, 100);
                
                showToast("Deep Auto-Fix complete! Click 'Apply & Run Build' to update Jenkins.");
                addTerminalLine("\n[AI Deep Fix] Pipeline hardening complete. Proposed script ready below. IMPORTANT: Click 'Apply & Run Build' to apply this script to your Jenkins job.", "success-msg");
            } else {
                showToast("No pipeline modification needed or error in app code.");
            }
        } else {
            const err = await resp.json();
            showToast("Deep fix error: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Failed to run Deep Auto-Fix.");
    } finally {
        if (deepBtn) {
            deepBtn.disabled = false;
            deepBtn.innerHTML = originalHtml;
            if (window.lucide) lucide.createIcons();
        }
    }
}

// Helpers
function clearConsole() {
    const terminal = document.getElementById("terminal-body");
    terminal.innerHTML = "";
    rawLogText = "";
    saveStateToLocalStorage();
}

function addTerminalLine(text, className = "") {
    const terminal = document.getElementById("terminal-body");
    const div = document.createElement("div");
    div.className = "terminal-line " + className;
    div.textContent = text;
    terminal.appendChild(div);
    terminal.scrollTop = terminal.scrollHeight;
}

let toastTimeout = null;

function showToast(message) {
    const toast = document.getElementById("toast");
    const toastMsg = document.getElementById("toast-message");
    if (!toast || !toastMsg) return;

    toastMsg.innerText = message;
    toast.classList.add("show");
    
    if (toastTimeout) {
        clearTimeout(toastTimeout);
    }
    
    // Check if it's a long error/exception to set an extended timeout (15s) or standard (3s)
    const lowerMsg = message.toLowerCase();
    const isLongOrError = lowerMsg.includes("failed") || 
                          lowerMsg.includes("error") || 
                          lowerMsg.includes("exception") || 
                          message.length > 100;
                          
    const duration = isLongOrError ? 15000 : 3000;
    
    toastTimeout = setTimeout(() => {
        toast.classList.remove("show");
    }, duration);
}

// Extract repository name from Git URL
function getRepoName(url) {
    if (!url) return "repo-name";
    let cleanUrl = url.trim().replace(/\/+$/, "").replace(/\.git$/, "");
    let parts = cleanUrl.split("/");
    return parts[parts.length - 1] || "repo-name";
}

// Calculate the environment-prefixed path and preview it in real-time
function updateResolvedPathPreview() {
    const deployMethod = document.getElementById("deployment-method") ? document.getElementById("deployment-method").value : "";
    const previewContainer = document.getElementById("resolved-path-preview");
    
    if (!previewContainer) return;
    
    if (deployMethod === "No Deployment" || !deployMethod) {
        previewContainer.style.display = "none";
        return;
    }
    
    const rawProjectName = document.getElementById("project-name") ? document.getElementById("project-name").value.trim() : "";
    const repoUrl = document.getElementById("repo-url") ? document.getElementById("repo-url").value : "";
    const repoName = getRepoName(repoUrl);
    const env = document.getElementById("deployment-env") ? document.getElementById("deployment-env").value : "";
    const pathSelect = document.getElementById("deployment-path-select") ? document.getElementById("deployment-path-select").value : "";
    
    let parentPath = "";
    if (pathSelect === "custom") {
        parentPath = (document.getElementById("custom-deployment-path") ? document.getElementById("custom-deployment-path").value.trim() : "") || "/var/www";
    } else {
        parentPath = pathSelect || "/var/www";
    }
    
    let separator = "/";
    if (parentPath.includes("\\")) {
        separator = "\\";
    }
    
    if (!parentPath.endsWith(separator)) {
        parentPath += separator;
    }
    
    const jobName = getSuffixedJobName(rawProjectName || "my-project", deployMethod, env);
    
    const resolvedPath = `${parentPath}${jobName}${separator}${repoName}`;
    previewContainer.innerText = `Resolved Deployment Path: ${resolvedPath}`;
    previewContainer.style.display = "block";
    
    window.resolvedDeploymentPath = resolvedPath;
}

// Apply the AI rewritten Jenkinsfile script to the job config and optionally re-trigger build
async function applyAIFix(autoTrigger = true) {
    if (!currentJobName) return;
    
    const fixedJenkinsfile = document.getElementById("diag-fixed-editor").value;
    if (!fixedJenkinsfile || !fixedJenkinsfile.trim()) {
        showToast("No proposed fix script available.");
        return;
    }
    
    const applyBtn = document.getElementById("apply-ai-fix-btn");
    const originalText = applyBtn.innerHTML;
    applyBtn.disabled = true;
    applyBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Applying Fix...`;
    if (window.lucide) lucide.createIcons();
    
    showToast("Applying proposed AI fix script...");
    
    try {
        // 1. Update the job configuration script
        const updateResp = await fetch("/api/jenkins/create-job", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                job_name: currentJobName,
                jenkinsfile_content: fixedJenkinsfile
            })
        });
        
        if (updateResp.ok) {
            showToast("Pipeline script updated successfully!");
            
            // Sync any Docker files modified in the Jenkinsfile back to workspace and tab
            await extractAndSyncDockerFiles(fixedJenkinsfile);
            
            // Also sync the main editor view
            document.getElementById("jenkinsfile-editor").value = fixedJenkinsfile;
            updateEditorHighlight();
            
            // Hide the diag fix panel after applying
            document.getElementById("diag-fix-container").style.display = "none";
            document.querySelector(".monitor-details-grid")?.classList.remove("has-diagnostic");
            
            // 2. Re-trigger the build if autoTrigger is enabled
            if (autoTrigger) {
                addTerminalLine("\n[AI Agent] Re-triggering pipeline run with the corrected script...", "system-msg");
                await triggerJenkinsBuild();
            } else {
                addTerminalLine("\n[AI Agent] Script applied to Jenkins job configuration successfully. Re-run disabled.", "system-msg");
                showToast("Script updated! Auto-run disabled.");
            }
        } else {
            const err = await updateResp.json();
            showToast("Failed to apply script fix: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Failed to apply AI script fix.");
    } finally {
        applyBtn.disabled = false;
        applyBtn.innerHTML = originalText;
        if (window.lucide) lucide.createIcons();
    }
}

// Dry-Run pipeline scripts to validate declarative linter grammar
async function dryRunJenkinsfile() {
    const fixedJenkinsfile = document.getElementById("diag-fixed-editor").value;
    if (!fixedJenkinsfile || !fixedJenkinsfile.trim()) {
        showToast("No script available to dry-run.");
        return;
    }
    
    const dryBtn = document.getElementById("dry-run-btn");
    const originalText = dryBtn.innerHTML;
    dryBtn.disabled = true;
    dryBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Checking...`;
    if (window.lucide) lucide.createIcons();
    
    showToast("Running dry-run validation...");
    
    try {
        const resp = await fetch("/api/jenkins/validate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                jenkinsfile_content: fixedJenkinsfile
            })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            if (data.status === "success") {
                lastDryRunError = null; // Clear dry-run error on success
                showToast("Linter Check Passed: " + data.message);
                addTerminalLine("\n[Dry-Run] " + data.message, "system-msg");
            } else {
                lastDryRunError = data.message; // Track dry-run failure error message
                showToast("Linter Check Failed: Check logs for details", "error");
                addTerminalLine("\n[Dry-Run Error] Pipeline validation failed:\n" + data.message, "error-msg");
            }
        } else {
            const err = await resp.json();
            showToast("Dry-run API error: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Failed to run dry-run validation.");
    } finally {
        dryBtn.disabled = false;
        dryBtn.innerHTML = originalText;
        if (window.lucide) lucide.createIcons();
    }
}

// AI Refinement Chatbot Helpers

function handleChatKeydown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendChatMessage();
    }
}

function clickChatSuggestion(text) {
    const input = document.getElementById("chat-input");
    if (input) {
        input.value = text;
        input.focus();
    }
}

function appendChatMessage(sender, text) {
    const container = document.getElementById("chat-messages");
    if (!container) return;
    
    const msgDiv = document.createElement("div");
    msgDiv.className = `chat-message ${sender}`;
    
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.innerText = text;
    
    msgDiv.appendChild(bubble);
    container.appendChild(msgDiv);
    
    container.scrollTop = container.scrollHeight;
    saveStateToLocalStorage();
    return msgDiv;
}

async function sendChatMessage() {
    const input = document.getElementById("chat-input");
    const sendBtn = document.getElementById("chat-send-btn");
    
    if (!input || !sendBtn) return;
    
    const text = input.value.trim();
    if (!text) return;
    
    // Clear input
    input.value = "";
    
    // Add User bubble
    appendChatMessage("user", text);
    
    // Add AI Typing Bubble
    const typingBubble = appendChatMessage("ai", "Thinking...");
    
    // Disable inputs
    input.disabled = true;
    sendBtn.disabled = true;
    
    try {
        const currentScript = document.getElementById("jenkinsfile-editor").value;
        const resp = await fetch("/api/jenkins/refine", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                current_jenkinsfile: currentScript,
                instruction: text
            })
        });
        
        // Remove typing bubble
        if (typingBubble) typingBubble.remove();
        
        if (resp.ok) {
            const data = await resp.json();
            
            // Update editor contents
            if (data.jenkinsfile && data.jenkinsfile.trim()) {
                document.getElementById("jenkinsfile-editor").value = data.jenkinsfile;
                updateEditorHighlight();
                
                appendChatMessage("ai", `I've updated the script successfully! ${data.explanation || ""}`);
                showToast("Pipeline refined by AI!");
            } else {
                appendChatMessage("ai", "The AI returned an empty response. Please try again.");
            }
        } else {
            const err = await resp.json();
            appendChatMessage("ai", `Sorry, I couldn't update the script. Error: ${err.detail || "Unknown error"}`);
        }
    } catch (e) {
        console.error(e);
        if (typingBubble) typingBubble.remove();
        appendChatMessage("ai", "An error occurred while refining the pipeline script.");
    } finally {
        input.disabled = false;
        sendBtn.disabled = false;
        input.focus();
    }
}

// AI Failure Diagnostics Chatbot Helpers
let diagChatHistory = [];

function handleDiagChatKeydown(event) {
    if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        sendDiagChatMessage();
    }
}

function appendDiagChatMessage(sender, text) {
    const container = document.getElementById("diag-chat-messages");
    if (!container) return;
    
    const msgDiv = document.createElement("div");
    msgDiv.className = `chat-message ${sender}`;
    
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.innerText = text;
    
    msgDiv.appendChild(bubble);
    container.appendChild(msgDiv);
    
    container.scrollTop = container.scrollHeight;
    saveStateToLocalStorage();
    return msgDiv;
}

async function sendDiagChatMessage() {
    const input = document.getElementById("diag-chat-input");
    const sendBtn = document.getElementById("diag-chat-send-btn");
    
    if (!input || !sendBtn) return;
    
    const text = input.value.trim();
    if (!text) return;
    
    input.value = "";
    
    // Append user bubble
    appendDiagChatMessage("user", text);
    diagChatHistory.push({ role: "user", content: text });
    
    // Append AI thinking bubble
    const typingBubble = appendDiagChatMessage("ai", "Thinking...");
    
    input.disabled = true;
    sendBtn.disabled = true;
    
    try {
        const activeScript = document.getElementById("jenkinsfile-editor").value;
        
        // Fetch current logs safely
        let logsText = "";
        if (currentJobName && currentBuildNumber) {
            try {
                const logsResp = await fetch(`/api/jenkins/logs/${currentJobName}/${currentBuildNumber}`);
                if (logsResp.ok) {
                    const logData = await logsResp.json();
                    logsText = logData.logs || "";
                }
            } catch (e) {
                console.warn("Could not fetch API logs, fallback to terminal body:", e);
            }
        }
        if (!logsText) {
            logsText = document.getElementById("terminal-body")?.innerText || "";
        }
        
        const resp = await fetch("/api/jenkins/analyze-failure/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                console_log: logsText,
                jenkinsfile: activeScript,
                message: text,
                chat_history: diagChatHistory.slice(0, -1) // Exclude the latest user message
            })
        });
        
        if (typingBubble) typingBubble.remove();
        
        if (resp.ok) {
            const data = await resp.json();
            
            // Append AI answer bubble
            appendDiagChatMessage("ai", data.response);
            diagChatHistory.push({ role: "model", content: data.response });
            
            // Update Proposed AI Fix Editor if a script changes was made
            const fixContainer = document.getElementById("diag-fix-container");
            const fixedEditor = document.getElementById("diag-fixed-editor");
            const fixedCode = document.getElementById("diag-fixed-code");
            
            if (data.fixed_jenkinsfile && data.fixed_jenkinsfile.trim()) {
                fixedEditor.value = data.fixed_jenkinsfile;
                fixedCode.textContent = data.fixed_jenkinsfile;
                Prism.highlightElement(fixedCode);
                fixContainer.style.display = "block";
                showToast("Proposed AI script fix updated!");
            }
        } else {
            const err = await resp.json();
            appendDiagChatMessage("ai", `Sorry, I couldn't process that. Error: ${err.detail || "Unknown error"}`);
        }
    } catch (e) {
        console.error(e);
        if (typingBubble) typingBubble.remove();
        appendDiagChatMessage("ai", "An error occurred while communicating with the AI Failure Assistant.");
    } finally {
        input.disabled = false;
        sendBtn.disabled = false;
        input.focus();
    }
}

async function triggerAutomatedFix() {
    const autoFixBtn = document.getElementById("diag-auto-fix-btn");
    if (!autoFixBtn) return;
    
    const originalText = autoFixBtn.innerHTML;
    autoFixBtn.disabled = true;
    autoFixBtn.innerHTML = `<i data-lucide="loader" class="spinner-icon"></i> Generating Auto-Fix...`;
    if (window.lucide) window.lucide.createIcons();
    
    const isDryRunError = !!lastDryRunError;
    
    // Append a message to the diagnostics chat
    const userMsg = isDryRunError 
        ? `Please generate an automated fix for this pipeline validation error: ${lastDryRunError}`
        : "Please generate an automated fix for this build failure.";
    appendDiagChatMessage("user", userMsg);
    diagChatHistory.push({ role: "user", content: userMsg });
    
    const typingBubble = appendDiagChatMessage("ai", "Analyzing log error and rewriting script...");
    
    try {
        const activeScript = document.getElementById("jenkinsfile-editor").value;
        let logsText = "";
        
        if (isDryRunError) {
            logsText = lastDryRunError;
        } else {
            const logsResp = await fetch(`/api/jenkins/logs/${currentJobName}/${currentBuildNumber}`);
            if (logsResp.ok) {
                const logData = await logsResp.json();
                logsText = logData.logs;
            }
        }
        
        const resp = await fetch("/api/jenkins/analyze-failure/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                console_log: logsText,
                jenkinsfile: activeScript,
                message: isDryRunError 
                    ? "Generate a complete fixed declarative Jenkinsfile script that resolves the syntax/linter failure identified in the validation output."
                    : "Generate a complete fixed declarative Jenkinsfile script that resolves the build failure identified in the logs.",
                chat_history: diagChatHistory.slice(0, -1)
            })
        });
        
        if (typingBubble) typingBubble.remove();
        
        if (resp.ok) {
            const data = await resp.json();
            
            // Append AI response
            appendDiagChatMessage("ai", data.response);
            diagChatHistory.push({ role: "model", content: data.response });
            
            const fixContainer = document.getElementById("diag-fix-container");
            const fixedEditor = document.getElementById("diag-fixed-editor");
            const fixedCode = document.getElementById("diag-fixed-code");
            
            if (data.fixed_jenkinsfile && data.fixed_jenkinsfile.trim()) {
                fixedEditor.value = data.fixed_jenkinsfile;
                fixedCode.textContent = data.fixed_jenkinsfile;
                Prism.highlightElement(fixedCode);
                fixContainer.style.display = "block";
                
                // Scroll fix container into view
                fixContainer.scrollIntoView({ behavior: 'smooth' });
                showToast("Auto-fix generated successfully!");
            } else {
                appendDiagChatMessage("ai", "I've analyzed the error, but the fix doesn't require a pipeline script change. Please follow the recommended steps above.");
                showToast("No pipeline script changes needed.", "info");
            }
        } else {
            const err = await resp.json();
            appendDiagChatMessage("ai", `Sorry, I couldn't generate the auto-fix. Error: ${err.detail || "Unknown error"}`);
        }
    } catch (e) {
        console.error(e);
        if (typingBubble) typingBubble.remove();
        appendDiagChatMessage("ai", "An error occurred while generating the auto-fix.");
    } finally {
        autoFixBtn.disabled = false;
        autoFixBtn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
    }
}

// Environment Variables Rows Management
function addWizardEnvRow(key = "", val = "") {
    const container = document.getElementById("wizard-env-vars-container");
    if (!container) return;
    
    const row = document.createElement("div");
    row.className = "env-row";
    row.style = "display: flex; gap: 0.5rem; align-items: center;";
    
    row.innerHTML = `
        <input type="text" placeholder="Key (e.g. DB_HOST)" class="env-key" value="${key}" style="flex: 1; font-size: 0.75rem; padding: 0.4rem 0.6rem; background: rgba(255,255,255,0.02); border: 1px solid var(--border-light); border-radius: 4px; color: #f3f4f6; outline: none;">
        <input type="text" placeholder="Value" class="env-value" value="${val}" style="flex: 1; font-size: 0.75rem; padding: 0.4rem 0.6rem; background: rgba(255,255,255,0.02); border: 1px solid var(--border-light); border-radius: 4px; color: #f3f4f6; outline: none;">
        <button type="button" class="btn secondary-btn" onclick="this.parentElement.remove(); saveStateToLocalStorage();" style="padding: 0.4rem; min-width: 30px; height: 30px; display: flex; align-items: center; justify-content: center; border-radius: 4px; border: 1px solid rgba(255,23,68,0.2); color: var(--danger);">
            <i data-lucide="trash-2" style="width: 12px; height: 12px;"></i>
        </button>
    `;
    
    container.appendChild(row);
    
    // Bind listeners to inputs of the new row
    const inputs = row.querySelectorAll("input");
    inputs.forEach(input => {
        input.addEventListener("input", saveStateToLocalStorage);
    });
    
    if (window.lucide) window.lucide.createIcons();
    saveStateToLocalStorage();
}

function collectEnvVars() {
    const container = document.getElementById("wizard-env-vars-container");
    if (!container) return {};
    
    const envs = {};
    const rows = container.querySelectorAll(".env-row");
    rows.forEach(row => {
        const key = row.querySelector(".env-key").value.trim();
        const val = row.querySelector(".env-value").value.trim();
        if (key) {
            envs[key] = val;
        }
    });
    return envs;
}

// Session State Persistence Helpers
function saveStateToLocalStorage() {
    try {
        const state = {
            projectName: document.getElementById("project-name").value,
            repoUrl: document.getElementById("repo-url").value,
            branch: document.getElementById("git-branch").value,
            credentialsId: document.getElementById("git-credentials-select").value,
            jenkinsAgent: document.getElementById("jenkins-agent").value,
            techStack: document.getElementById("tech-stack").value,
            buildTool: document.getElementById("build-tool").value,
            deploymentMethod: document.getElementById("deployment-method").value,
            deploymentEnv: document.getElementById("deployment-env") ? document.getElementById("deployment-env").value : null,
            deploymentPathSelect: document.getElementById("deployment-path-select") ? document.getElementById("deployment-path-select").value : null,
            customDeploymentPath: document.getElementById("custom-deployment-path") ? document.getElementById("custom-deployment-path").value : null,
            publishRegistry: document.getElementById("publish-registry").checked,
            secTrivy: document.getElementById("sec-trivy") ? document.getElementById("sec-trivy").checked : false,
            secSast: document.getElementById("sec-sast") ? document.getElementById("sec-sast").checked : false,
            secDast: document.getElementById("sec-dast") ? document.getElementById("sec-dast").checked : false,
            envVars: collectEnvVars(),
            
            // Tab & Steps
            currentStep: currentStep,
            currentTab: currentTab,
            generatedData: generatedData,
            
            // UI visibility
            pipelineResultsVisible: document.getElementById("pipeline-results").style.display === "block",
            pipelinePlaceholderVisible: document.getElementById("pipeline-placeholder").style.display === "block",
            
            // Content fields
            jenkinsfileEditorValue: document.getElementById("jenkinsfile-editor").value,
            jenkinsfileCodeHtml: document.getElementById("jenkinsfile-code").innerHTML,
            resJobType: document.getElementById("res-job-type").innerText,
            resJobTypeReason: document.getElementById("res-job-type-reason").innerText,
            resWorkflowExplanation: document.getElementById("res-workflow-explanation").innerText,
            resDeploymentSteps: document.getElementById("res-deployment-steps").innerText,
            resBestPracticesHtml: document.getElementById("res-best-practices").innerHTML,
            
            // Diagnostic report
            diagnosticReportVisible: document.getElementById("ai-diagnostic-report").style.display === "block",
            diagnosticReportHtml: document.getElementById("ai-diagnostic-report").innerHTML,
            diagChatHistory: diagChatHistory,
            
            // Chat
            chatMessagesHtml: document.getElementById("chat-messages").innerHTML,
            diagChatMessagesHtml: document.getElementById("diag-chat-messages").innerHTML,
            
            // Terminal Logs & Build Status
            terminalHtml: document.getElementById("terminal-body").innerHTML,
            rawLogText: rawLogText,
            showFullLogs: document.getElementById("toggle-full-logs") ? document.getElementById("toggle-full-logs").checked : false,
            currentJobName: currentJobName,
            currentBuildNumber: currentBuildNumber,
            isPolling: isPolling,
            buildDurationSeconds: buildDurationSeconds,
            
            // Docker configurations
            generatedDockerData: generatedDockerData,
            activeDockerFile: activeDockerFile,
            dockerPlaceholderVisible: document.getElementById("docker-placeholder") ? document.getElementById("docker-placeholder").style.display === "block" : true,
            dockerResultsVisible: document.getElementById("docker-results") ? document.getElementById("docker-results").style.display === "block" : false
        };
        localStorage.setItem("devops_copilot_state", JSON.stringify(state));
    } catch (e) {
        console.error("Failed to save state to localStorage:", e);
    }
}

function loadStateFromLocalStorage() {
    try {
        const raw = localStorage.getItem("devops_copilot_state");
        if (!raw) return;
        
        const state = JSON.parse(raw);
        if (!state) return;
        
        // Restore Wizard Inputs
        if (state.projectName !== undefined) document.getElementById("project-name").value = state.projectName;
        if (state.repoUrl !== undefined) document.getElementById("repo-url").value = state.repoUrl;
        if (state.branch !== undefined) document.getElementById("git-branch").value = state.branch;
        if (state.credentialsId !== undefined) document.getElementById("git-credentials-select").value = state.credentialsId;
        if (state.jenkinsAgent !== undefined) document.getElementById("jenkins-agent").value = state.jenkinsAgent;
        if (state.techStack !== undefined) {
            document.getElementById("tech-stack").value = state.techStack;
            const cards = document.querySelectorAll('.select-card[data-group="stack"]');
            cards.forEach(c => {
                if (c.getAttribute("data-value") === state.techStack) c.classList.add("selected");
                else c.classList.remove("selected");
            });
            handleStackChange(state.techStack);
        }
        if (state.buildTool !== undefined) {
            document.getElementById("build-tool").value = state.buildTool;
            const cards = document.querySelectorAll('.select-card[data-group="tool"]');
            cards.forEach(c => {
                if (c.getAttribute("data-value") === state.buildTool) c.classList.add("selected");
                else c.classList.remove("selected");
            });
        }
        if (state.deploymentMethod !== undefined) {
            document.getElementById("deployment-method").value = state.deploymentMethod;
            const cards = document.querySelectorAll('.select-card[data-group="deploy"]');
            cards.forEach(c => {
                if (c.getAttribute("data-value") === state.deploymentMethod) c.classList.add("selected");
                else c.classList.remove("selected");
            });
            handleDeployChange(state.deploymentMethod);
        }
        if (state.deploymentEnv !== undefined && document.getElementById("deployment-env")) {
            document.getElementById("deployment-env").value = state.deploymentEnv;
        }
        if (state.deploymentPathSelect !== undefined && document.getElementById("deployment-path-select")) {
            document.getElementById("deployment-path-select").value = state.deploymentPathSelect;
            handleDeployPathSelectChange();
        }
        if (state.customDeploymentPath !== undefined && document.getElementById("custom-deployment-path")) {
            document.getElementById("custom-deployment-path").value = state.customDeploymentPath;
        }
        if (state.publishRegistry !== undefined) {
            document.getElementById("publish-registry").checked = state.publishRegistry;
        }
        if (state.secTrivy !== undefined && document.getElementById("sec-trivy")) {
            document.getElementById("sec-trivy").checked = state.secTrivy;
        }
        if (state.secSast !== undefined && document.getElementById("sec-sast")) {
            document.getElementById("sec-sast").checked = state.secSast;
        }
        if (state.secDast !== undefined && document.getElementById("sec-dast")) {
            document.getElementById("sec-dast").checked = state.secDast;
        }
        
        // Restore Environment Variables
        if (state.envVars) {
            const container = document.getElementById("wizard-env-vars-container");
            if (container) {
                container.innerHTML = "";
                Object.entries(state.envVars).forEach(([k, v]) => {
                    addWizardEnvRow(k, v);
                });
            }
        }
        
        // Restore Generated Data & UI visibility
        generatedData = state.generatedData || null;
        if (state.pipelineResultsVisible) {
            document.getElementById("pipeline-results").style.display = "block";
            document.getElementById("pipeline-placeholder").style.display = "none";
            document.getElementById("explanation-placeholder").style.display = "none";
            document.getElementById("explanation-results").style.display = "flex";
            
            document.getElementById("jenkinsfile-editor").value = state.jenkinsfileEditorValue || "";
            document.getElementById("jenkinsfile-code").innerHTML = state.jenkinsfileCodeHtml || "";
            document.getElementById("res-job-type").innerText = state.resJobType || "Pipeline";
            document.getElementById("res-job-type-reason").innerText = state.resJobTypeReason || "";
            document.getElementById("res-workflow-explanation").innerText = state.resWorkflowExplanation || "";
            document.getElementById("res-deployment-steps").innerText = state.resDeploymentSteps || "";
            document.getElementById("res-best-practices").innerHTML = state.resBestPracticesHtml || "";
        } else {
            document.getElementById("pipeline-results").style.display = "none";
            document.getElementById("pipeline-placeholder").style.display = "block";
            document.getElementById("explanation-placeholder").style.display = "block";
            document.getElementById("explanation-results").style.display = "none";
        }
        
        // Restore Diagnostic report
        if (state.diagnosticReportVisible) {
            document.getElementById("ai-diagnostic-report").style.display = "block";
            document.getElementById("ai-diagnostic-report").innerHTML = state.diagnosticReportHtml;
            document.querySelector(".monitor-details-grid")?.classList.add("has-diagnostic");
        } else {
            document.getElementById("ai-diagnostic-report").style.display = "none";
            document.querySelector(".monitor-details-grid")?.classList.remove("has-diagnostic");
        }
        
        diagChatHistory = state.diagChatHistory || [];
        
        // Restore Chatbox HTMLs
        if (state.chatMessagesHtml) {
            document.getElementById("chat-messages").innerHTML = state.chatMessagesHtml;
        }
        if (state.diagChatMessagesHtml) {
            document.getElementById("diag-chat-messages").innerHTML = state.diagChatMessagesHtml;
        }
        
        // Restore Terminal Logs
        rawLogText = state.rawLogText || "";
        if (state.showFullLogs !== undefined && document.getElementById("toggle-full-logs")) {
            document.getElementById("toggle-full-logs").checked = state.showFullLogs;
        }
        if (state.terminalHtml && document.getElementById("terminal-body")) {
            document.getElementById("terminal-body").innerHTML = state.terminalHtml;
        }
        
        currentJobName = state.currentJobName || null;
        currentBuildNumber = state.currentBuildNumber || null;
        
        // Restore active Step & Tab
        if (state.currentStep) {
            currentStep = state.currentStep;
            goToStep(currentStep);
        }
        if (state.currentTab) {
            switchTab(state.currentTab);
        }
        
        // Resume polling if it was active
        if (state.isPolling && currentJobName && currentBuildNumber) {
            startBuildPolling(currentJobName, currentBuildNumber, state.buildDurationSeconds || 0);
        }
        
        // Restore Docker Configurations
        generatedDockerData = state.generatedDockerData || null;
        activeDockerFile = state.activeDockerFile || "Dockerfile";
        
        if (state.dockerResultsVisible && generatedDockerData) {
            if (document.getElementById("docker-placeholder")) document.getElementById("docker-placeholder").style.display = "none";
            if (document.getElementById("docker-results")) {
                document.getElementById("docker-results").style.display = "flex";
                document.getElementById("docker-summary").innerText = generatedDockerData.summary;
                document.getElementById("docker-commit").innerText = generatedDockerData.commit_message;
                switchActiveDockerFile(activeDockerFile);
            }
        } else {
            if (document.getElementById("docker-placeholder")) document.getElementById("docker-placeholder").style.display = "block";
            if (document.getElementById("docker-results")) document.getElementById("docker-results").style.display = "none";
        }
        
        updateResolvedPathPreview();
        
        // Sync history dropdown with restored currentJobName. If it's a fresh server and the job is missing, clear inputs.
        setTimeout(() => {
            const selectEl = document.getElementById("pipeline-history-select");
            if (selectEl) {
                if (currentJobName) {
                    const exists = Array.from(selectEl.options).some(opt => opt.value === currentJobName);
                    if (exists) {
                        selectEl.value = currentJobName;
                        loadHistoricalPipeline(); // Automatically reload the server configurations for the restored job
                    } else {
                        console.log("Cached job not found on server (fresh Jenkins). Clearing cached session.");
                        resetWizardInputs();
                    }
                } else {
                    selectEl.value = "";
                }
            }
        }, 450);
    } catch (e) {
        console.error("Failed to load state from localStorage:", e);
    }
}

function goToStep(step) {
    for (let i = 1; i <= 3; i++) {
        const pane = document.getElementById(`step-pane-${i}`);
        if (pane) pane.classList.remove("active");
        
        const indicator = document.querySelector(`.step-indicator[data-step="${i}"]`);
        if (indicator) {
            indicator.classList.remove("active", "completed");
            if (i < step) {
                indicator.classList.add("completed");
            } else if (i === step) {
                indicator.classList.add("active");
            }
        }
    }
    const targetPane = document.getElementById(`step-pane-${step}`);
    if (targetPane) targetPane.classList.add("active");
    currentStep = step;
    saveStateToLocalStorage();
}

function clearDashboardState() {
    if (confirm("Are you sure you want to reset the workspace? This will clear all generated pipelines, active chatbot logs, and environment configurations.")) {
        localStorage.removeItem("devops_copilot_state");
        window.location.reload();
    }
}

// Docker Configurations Generator Functions
async function generateDockerConfig() {
    // Overwrite check: If Docker files already exist (e.g. generated or synced from chatbot)
    if (generatedDockerData && generatedDockerData.files && generatedDockerData.files.length > 0) {
        const confirmOverwrite = confirm("Regenerating the Docker configurations will overwrite your current file edits or chatbot fixes. Do you want to proceed?");
        if (!confirmOverwrite) return;
    }

    const placeholder = document.getElementById("docker-placeholder");
    const results = document.getElementById("docker-results");
    
    // Read check states
    const hasDockerfile = document.getElementById("docker-opt-dockerfile")?.checked || false;
    const hasCompose = document.getElementById("docker-opt-compose")?.checked || false;
    const hasIgnore = document.getElementById("docker-opt-ignore")?.checked || false;
    
    const filesRequested = [];
    if (hasDockerfile) filesRequested.push("Dockerfile");
    if (hasCompose) filesRequested.push("docker-compose.yml");
    if (hasIgnore) filesRequested.push(".dockerignore");
    
    if (filesRequested.length === 0) {
        showToast("Please select at least one configuration file to generate.");
        return;
    }
    
    // Read parameters from wizard
    const techStack = document.getElementById("tech-stack").value;
    const buildTool = document.getElementById("build-tool").value;
    const envVars = collectEnvVars();
    
    if (!techStack) {
        showToast("Please configure Step 2 (Tech Stack) of the wizard first.");
        return;
    }
    
    const portVal = parseInt(document.getElementById("docker-expose-port")?.value || "80", 10);
    // Read deployment environment from wizard (dev/qa/prod) to generate the right Dockerfile strategy
    const deploymentEnv = document.getElementById("deployment-env")?.value || "prod";
    
    const placeholderBtn = placeholder ? placeholder.querySelector("button") : null;
    const resultsBtn = results ? results.querySelector("button[onclick='generateDockerConfig()']") : null;
    const activeBtn = (results && results.style.display === "flex") ? resultsBtn : placeholderBtn;
    
    if (!activeBtn) return;
    const originalText = activeBtn.innerHTML;
    activeBtn.disabled = true;
    activeBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Generating...`;
    if (window.lucide) window.lucide.createIcons();
    
    try {
        const resp = await fetch("/api/generate-docker", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                tech_stack: techStack,
                build_tool: buildTool,
                start_command: "",
                env_vars: envVars,
                runtime_version: "latest",
                files_requested: filesRequested,
                port: portVal,
                deployment_env: deploymentEnv
            })
        });
        
        if (resp.ok) {
            generatedDockerData = await resp.json();
            if (generatedDockerData.files) {
                generatedDockerData.files = generatedDockerData.files.filter(f => filesRequested.includes(f.filepath));
            }
            
            placeholder.style.display = "none";
            results.style.display = "flex";
            
            document.getElementById("docker-summary").innerText = generatedDockerData.summary;
            document.getElementById("docker-commit").innerText = generatedDockerData.commit_message;
            
            // Default file view to the first generated file
            if (generatedDockerData.files && generatedDockerData.files.length > 0) {
                switchActiveDockerFile(generatedDockerData.files[0].filepath);
            }
            
            showToast("Docker configuration generated successfully!");
            saveStateToLocalStorage();
            
            // If they clicked the results button ("Apply & Regenerate"), automatically update the Jenkinsfile and switch to review!
            if (activeBtn === resultsBtn) {
                const editor = document.getElementById("jenkinsfile-editor");
                if (editor && editor.value.trim()) {
                    showToast("Refining Jenkinsfile script...");
                    const hasCompose = generatedDockerData.files.some(f => f.filepath === "docker-compose.yml");
                    const rawProjName = document.getElementById("project-name")?.value || "tester";
                    const envVal = document.getElementById("deployment-env")?.value || "";
                    const deployMethod = document.getElementById("deployment-method")?.value || "";
                    const cleanProjName = getSuffixedJobName(rawProjName, deployMethod, envVal).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
                    
                    let refineInstruction = "Refactor this pipeline script to build and deploy using the Docker configuration. Since these files might not be committed to Git yet, add a 'Prepare Docker Files' stage at the very beginning of the pipeline that writes the generated files contents using the Jenkins 'writeFile' utility step (using triple single quotes ''' for raw text to prevent escaping or syntax issues). Here are the files to write:\n\n" + JSON.stringify(generatedDockerData.files) + "\n\n";
                    if (hasCompose) {
                        refineInstruction += `For the build and deployment stages, use docker-compose commands (e.g. docker-compose -p ${cleanProjName} up -d --build) to manage the lifecycle of the container.`;
                    } else {
                        refineInstruction += `For the build and deployment stages, use direct docker commands: build the image using 'docker build -t ${cleanProjName}:\${BUILD_NUMBER} .' and deploy it by stopping/removing any existing container named '${cleanProjName}' and running a new container in detached mode mapping host port ${portVal} to the actual port exposed inside the generated Dockerfile (e.g. 'docker run -d --name ${cleanProjName} -p ${portVal}:<container_exposed_port> ${cleanProjName}:\${BUILD_NUMBER}').`;
                    }
                    
                    const refineResp = await fetch("/api/jenkins/refine", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            current_jenkinsfile: editor.value,
                            instruction: refineInstruction
                        })
                    });
                    
                    if (refineResp.ok) {
                        const refineData = await refineResp.json();
                        if (refineData.jenkinsfile && refineData.jenkinsfile.trim()) {
                            editor.value = refineData.jenkinsfile;
                            updateEditorHighlight();
                            if (generatedData) {
                                generatedData.jenkinsfile = refineData.jenkinsfile;
                            }
                            showToast("Jenkinsfile updated! Reviewing script...");
                            switchTab("pipeline-tab");
                            saveStateToLocalStorage();
                        }
                    } else {
                        const err = await refineResp.json();
                        showToast("Failed to automatically refine Jenkinsfile: " + (err.detail || "Server error"), "error");
                    }
                }
            }
        } else {
            const err = await resp.json();
            showToast("Dockerization failed: " + (err.detail || "Server error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Connection to containerization backend failed.");
    } finally {
        activeBtn.disabled = false;
        activeBtn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
    }
}

function saveCurrentDockerFileEdits() {
    if (!generatedDockerData || !generatedDockerData.files) return;
    const editor = document.getElementById("docker-editor");
    if (editor && activeDockerFile && editor.value.trim() !== "") {
        const fileItem = generatedDockerData.files.find(f => f.filepath === activeDockerFile);
        if (fileItem) {
            fileItem.content = editor.value;
        }
    }
}

function handleDockerEditorInput() {
    saveCurrentDockerFileEdits();
    updateDockerEditorHighlight();
    saveStateToLocalStorage();
}

function updateDockerEditorHighlight() {
    const editor = document.getElementById("docker-editor");
    const codeEl = document.getElementById("docker-code");
    if (editor && codeEl) {
        codeEl.textContent = editor.value;
        if (window.Prism) Prism.highlightElement(codeEl);
    }
}

function switchActiveDockerFile(filename) {
    // Guard: Docker files must be generated before switching tabs
    if (!generatedDockerData || !generatedDockerData.files || generatedDockerData.files.length === 0) return;
    
    if (activeDockerFile !== filename) {
        saveCurrentDockerFileEdits();
    }
    activeDockerFile = filename;
    
    // Update tabs active state and visibility
    const tabs = ["Dockerfile", "docker-compose.yml", ".dockerignore"];
    tabs.forEach(t => {
        const btnId = t === "Dockerfile" ? "tab-file-Dockerfile" : t === "docker-compose.yml" ? "tab-file-docker-compose" : "tab-file-dockerignore";
        const btn = document.getElementById(btnId);
        if (btn) {
            const isGenerated = generatedDockerData.files.some(f => f.filepath === t);
            if (isGenerated) {
                btn.style.display = "inline-flex";
                if (t === filename) {
                    btn.classList.add("active-file-tab", "primary-btn");
                    btn.classList.remove("secondary-btn");
                } else {
                    btn.classList.remove("active-file-tab", "primary-btn");
                    btn.classList.add("secondary-btn");
                }
            } else {
                btn.style.display = "none";
            }
        }
    });
    
    document.getElementById("docker-filename").innerText = filename;
    
    const fileItem = generatedDockerData.files.find(f => f.filepath === filename);
    const editor = document.getElementById("docker-editor");
    const codeEl = document.getElementById("docker-code");
    
    if (fileItem) {
        if (editor) editor.value = fileItem.content;
        if (codeEl) codeEl.textContent = fileItem.content;
        
        // Update language class for prism
        if (codeEl) {
            codeEl.className = "";
            if (filename === "Dockerfile") {
                codeEl.classList.add("language-dockerfile");
            } else if (filename.endsWith(".yml") || filename.endsWith(".yaml")) {
                codeEl.classList.add("language-yaml");
            } else {
                codeEl.classList.add("language-gitignore");
            }
            if (window.Prism) Prism.highlightElement(codeEl);
        }
    }
}

function copyActiveDockerFile() {
    if (!generatedDockerData) return;
    const fileItem = generatedDockerData.files.find(f => f.filepath === activeDockerFile);
    if (fileItem) {
        navigator.clipboard.writeText(fileItem.content).then(() => {
            showToast(`${activeDockerFile} copied to clipboard!`);
        });
    }
}

async function saveDockerFilesToWorkspace() {
    saveCurrentDockerFileEdits();
    if (!generatedDockerData) return;
    
    const saveBtn = document.getElementById("save-docker-btn");
    const originalText = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Creating...`;
    if (window.lucide) window.lucide.createIcons();
    
    // Automatically generate pipeline first if it doesn't exist yet
    const editor = document.getElementById("jenkinsfile-editor");
    if (editor && !editor.value.trim()) {
        showToast("Generating Jenkinsfile first...");
        try {
            await generatePipeline();
            if (!editor.value.trim()) {
                showToast("Failed to generate Jenkinsfile. Make sure Wizard inputs are valid.");
                saveBtn.disabled = false;
                saveBtn.innerHTML = originalText;
                if (window.lucide) window.lucide.createIcons();
                return;
            }
        } catch (genErr) {
            console.error("Auto generation failed", genErr);
            showToast("Failed to auto-generate Jenkinsfile.");
            saveBtn.disabled = false;
            saveBtn.innerHTML = originalText;
            if (window.lucide) window.lucide.createIcons();
            return;
        }
    }
    
    try {
        const resp = await fetch("/api/save-docker", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                files: generatedDockerData.files
            })
        });
        
        if (resp.ok) {
            showToast("Docker files saved directly to project root!");
            
            const editor = document.getElementById("jenkinsfile-editor");
            if (editor && editor.value.trim()) {
                const hasDockerStage = editor.value.includes("Docker Build") || editor.value.includes("Prepare Docker Files");
                let shouldRefine = true;
                if (hasDockerStage) {
                    shouldRefine = confirm("Your Jenkinsfile already contains Docker build/deploy stages. Do you want to re-align/refine the pipeline script with the current Docker tab configurations?\n(Click 'Cancel' to save the files to the workspace without modifying your pipeline script)");
                }
                
                if (shouldRefine) {
                    showToast("Updating Jenkinsfile to use Docker workflow...");
                    
                    const hasCompose = generatedDockerData.files.some(f => f.filepath === "docker-compose.yml");
                    const rawProjName = document.getElementById("project-name")?.value || "tester";
                    const envVal = document.getElementById("deployment-env")?.value || "";
                    const deployMethod = document.getElementById("deployment-method")?.value || "";
                    const cleanProjName = getSuffixedJobName(rawProjName, deployMethod, envVal).toLowerCase().replace(/[^a-z0-9_-]/g, "-");
                    
                    let refineInstruction = "Refactor this pipeline script to build and deploy using the Docker configuration. Since these files might not be committed to Git yet, add a 'Prepare Docker Files' stage at the very beginning of the pipeline that writes the generated files contents using the Jenkins 'writeFile' utility step (using triple single quotes ''' for raw text to prevent escaping or syntax issues). Here are the files to write:\n\n" + JSON.stringify(generatedDockerData.files) + "\n\n";
                    const portVal = parseInt(document.getElementById("docker-expose-port")?.value || "80", 10);
                    if (hasCompose) {
                        refineInstruction += `For the build and deployment stages, use docker-compose commands (e.g. docker-compose -p ${cleanProjName} up -d --build) to manage the lifecycle of the container.`;
                    } else {
                        refineInstruction += `For the build and deployment stages, use direct docker commands: build the image using 'docker build -t ${cleanProjName}:\${BUILD_NUMBER} .' and deploy it by stopping/removing any existing container named '${cleanProjName}' and running a new container in detached mode mapping host port ${portVal} to the actual port exposed inside the generated Dockerfile (e.g. 'docker run -d --name ${cleanProjName} -p ${portVal}:<container_exposed_port> ${cleanProjName}:\${BUILD_NUMBER}').`;
                    }

                    const refineResp = await fetch("/api/jenkins/refine", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            current_jenkinsfile: editor.value,
                            instruction: refineInstruction
                        })
                    });
                    
                    if (refineResp.ok) {
                        const refineData = await refineResp.json();
                        if (refineData.jenkinsfile && refineData.jenkinsfile.trim()) {
                            editor.value = refineData.jenkinsfile;
                            updateEditorHighlight();
                            
                            if (generatedData) {
                                generatedData.jenkinsfile = refineData.jenkinsfile;
                            }
                            
                            showToast("Jenkinsfile updated! Publishing to Jenkins...");
                            await publishToJenkins(true);
                            
                            showToast("Job updated! Redirecting to Build Monitor...");
                            switchTab("monitor-tab");
                            saveStateToLocalStorage();
                        }
                    } else {
                        const err = await refineResp.json();
                        showToast("Failed to automatically update Jenkinsfile: " + (err.detail || "Server error"), "error");
                    }
                } else {
                    showToast("Publishing current script to Jenkins...");
                    await publishToJenkins(true);
                    
                    showToast("Job updated! Redirecting to Build Monitor...");
                    switchTab("monitor-tab");
                    saveStateToLocalStorage();
                }
            }
        } else {
            const err = await resp.json();
            showToast("Failed to save files: " + (err.detail || "Server error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Error communicating with saving endpoint.");
    } finally {
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
    }
}

// Remote .env Editor Functions
async function openEnvEditor() {
    if (!currentJobName) {
        showToast("Please generate or load a job first.");
        return;
    }
    
    const modal = document.getElementById("env-modal");
    const textarea = document.getElementById("env-content-textarea");
    const pathDisplay = document.getElementById("env-file-path-display");
    
    textarea.value = "Loading environment configurations...";
    pathDisplay.innerText = "Checking remote workspace...";
    modal.style.display = "flex";
    if (window.lucide) window.lucide.createIcons();
    
    try {
        const resp = await fetch(`/api/jenkins/env/${currentJobName}`);
        if (resp.ok) {
            const data = await resp.json();
            textarea.value = data.content;
            pathDisplay.innerText = data.filepath;
        } else {
            showToast("Failed to fetch environment file.");
            closeEnvEditor();
        }
    } catch (e) {
        console.error(e);
        showToast("Error checking remote environment configuration.");
        closeEnvEditor();
    }
}

function closeEnvEditor() {
    document.getElementById("env-modal").style.display = "none";
}

async function saveEnvFile() {
    if (!currentJobName) return;
    
    const saveBtn = document.getElementById("save-env-btn");
    const originalText = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Saving...`;
    if (window.lucide) window.lucide.createIcons();
    
    const content = document.getElementById("env-content-textarea").value;
    
    try {
        const resp = await fetch(`/api/jenkins/env/${currentJobName}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: content })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            showToast("Remote .env file updated successfully!");
            document.getElementById("env-file-path-display").innerText = data.filepath;
            closeEnvEditor();
        } else {
            const err = await resp.json();
            showToast("Failed to update .env: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Error saving environment configurations.");
    } finally {
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
    }
}

function resetWizardInputs() {
    // General
    document.getElementById("project-name").value = "";
    document.getElementById("repo-url").value = "";
    document.getElementById("git-branch").value = "main";
    document.getElementById("git-credentials-select").value = "none";
    document.getElementById("jenkins-agent").value = "any";
    
    // Tech Stack
    document.getElementById("tech-stack").value = "";
    const stackCards = document.querySelectorAll('.select-card[data-group="stack"]');
    stackCards.forEach(c => c.classList.remove("selected"));
    
    // Build Tool
    document.getElementById("build-tool").value = "";
    const toolCards = document.querySelectorAll('.select-card[data-group="tool"]');
    toolCards.forEach(c => c.classList.remove("selected"));
    
    // Deploy
    document.getElementById("deployment-method").value = "";
    const deployCards = document.querySelectorAll('.select-card[data-group="deploy"]');
    deployCards.forEach(c => c.classList.remove("selected"));
    
    const envContainer = document.getElementById("deployment-env-container");
    if (envContainer) envContainer.style.display = "none";
    const pathContainer = document.getElementById("deployment-path-container");
    if (pathContainer) pathContainer.style.display = "none";
    const customContainer = document.getElementById("custom-path-input-container");
    if (customContainer) customContainer.style.display = "none";
    const preview = document.getElementById("resolved-path-preview");
    if (preview) preview.style.display = "none";
    
    // Env vars
    const varsContainer = document.getElementById("wizard-env-vars-container");
    if (varsContainer) varsContainer.innerHTML = "";
    
    // Security checklists
    document.getElementById("publish-registry").checked = false;
    if (document.getElementById("sec-trivy")) document.getElementById("sec-trivy").checked = false;
    if (document.getElementById("sec-sast")) document.getElementById("sec-sast").checked = false;
    if (document.getElementById("sec-dast")) document.getElementById("sec-dast").checked = false;
    
    // Editor
    document.getElementById("jenkinsfile-editor").value = "";
    updateEditorHighlight();
    
    // Reset global data
    generatedData = null;
    currentJobName = null;
    currentBuildNumber = null;
    
    // Show placeholders
    document.getElementById("pipeline-results").style.display = "none";
    document.getElementById("pipeline-placeholder").style.display = "block";
    document.getElementById("explanation-results").style.display = "none";
    document.getElementById("explanation-placeholder").style.display = "block";
    
    // Reset Docker Config Tab
    generatedDockerData = null;
    document.getElementById("docker-results").style.display = "none";
    document.getElementById("docker-placeholder").style.display = "flex";
    
    // Go to first step
    goToStep(1);
    
    // Save state
    saveStateToLocalStorage();
}

function parseWriteFileContent(jenkinsfile, filename) {
    const escapedFilename = filename.replace(/\./g, '\\.');
    const pattern = new RegExp(
        `writeFile\\s*\\(?\\s*file\\s*:\\s*['"]` + escapedFilename + `['"]\\s*,\\s*text\\s*:\\s*(['"]{1,3})([\\s\\S]*?)\\1\\s*\\)?`
    );
    const match = jenkinsfile.match(pattern);
    if (match && match[2]) {
        return match[2].trim();
    }
    return null;
}

async function extractAndSyncDockerFiles(jenkinsfile) {
    const filesToSync = [];
    const possibleFiles = ["Dockerfile", "docker-compose.yml", ".dockerignore"];
    
    possibleFiles.forEach(filename => {
        const content = parseWriteFileContent(jenkinsfile, filename);
        if (content !== null) {
            filesToSync.push({ filepath: filename, content: content });
        }
    });
    
    if (filesToSync.length > 0) {
        console.log("Extracted Docker configurations to sync:", filesToSync);
        
        if (generatedDockerData) {
            generatedDockerData.files = filesToSync;
            const placeholder = document.getElementById("docker-placeholder");
            const results = document.getElementById("docker-results");
            if (placeholder) placeholder.style.display = "none";
            if (results) results.style.display = "flex";
            
            if (typeof switchActiveDockerFile === "function") {
                const exists = filesToSync.some(f => f.filepath === activeDockerFile);
                switchActiveDockerFile(exists ? activeDockerFile : filesToSync[0].filepath);
            }
        } else {
            generatedDockerData = {
                status: "success",
                files: filesToSync,
                commit_message: "chore(docker): update AI-corrected Docker configuration files",
                summary: "AI-corrected Docker configurations synchronized from build fix."
            };
            const placeholder = document.getElementById("docker-placeholder");
            const results = document.getElementById("docker-results");
            if (placeholder) placeholder.style.display = "none";
            if (results) {
                results.style.display = "flex";
                document.getElementById("docker-summary").innerText = generatedDockerData.summary;
                document.getElementById("docker-commit").innerText = generatedDockerData.commit_message;
                if (typeof switchActiveDockerFile === "function") {
                    switchActiveDockerFile(filesToSync[0].filepath);
                }
            }
        }
        
        try {
            await fetch("/api/save-docker", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ files: filesToSync })
            });
            showToast("Docker files synced and saved to workspace root!");
        } catch (e) {
            console.error("Failed to save synced Docker files to workspace:", e);
        }
        saveStateToLocalStorage();
    }
}

// Download and Visualizer Utilities
function downloadJenkinsfile() {
    const content = document.getElementById("jenkinsfile-editor").value;
    if (!content.trim()) {
        showToast("No pipeline script generated to download.");
        return;
    }
    
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Jenkinsfile";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Jenkinsfile download started!");
}

function downloadActiveDockerFile() {
    if (!generatedDockerData) return;
    const fileItem = generatedDockerData.files.find(f => f.filepath === activeDockerFile);
    if (!fileItem) return;
    
    const blob = new Blob([fileItem.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeDockerFile;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`${activeDockerFile} download started!`);
}

function extractPipelineStages(jenkinsfile) {
    const stages = [];
    const regex = /stage\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
    let match;
    while ((match = regex.exec(jenkinsfile)) !== null) {
        stages.push(match[1]);
    }
    return stages;
}

function updatePipelineStagesTrack(jenkinsfile) {
    const track = document.getElementById("pipeline-stages-track");
    const container = document.getElementById("pipeline-visualizer-card");
    if (!track || !container) return;
    
    const stages = extractPipelineStages(jenkinsfile);
    if (stages.length === 0) {
        container.style.display = "none";
        return;
    }
    
    container.style.display = "flex";
    track.innerHTML = "";
    
    stages.forEach((stg, idx) => {
        const node = document.createElement("div");
        node.className = "stage-node";
        node.id = `stage-node-${stg.replace(/[^a-zA-Z0-9]/g, '_')}`;
        node.style.display = "flex";
        node.style.alignItems = "center";
        node.style.gap = "0.35rem";
        node.style.fontSize = "0.72rem";
        node.style.color = "var(--text-muted)";
        node.style.padding = "0.15rem 0.4rem";
        node.style.borderRadius = "4px";
        node.style.background = "rgba(255,255,255,0.01)";
        node.style.border = "1px solid transparent";
        node.style.transition = "all 0.3s ease";
        
        const dot = document.createElement("div");
        dot.className = "stage-dot";
        dot.style.width = "10px";
        dot.style.height = "10px";
        dot.style.borderRadius = "50%";
        dot.style.border = "1.5px solid var(--border-light)";
        dot.style.background = "transparent";
        dot.style.transition = "all 0.3s ease";
        
        const span = document.createElement("span");
        span.innerText = stg;
        span.style.fontWeight = "500";
        
        node.appendChild(dot);
        node.appendChild(span);
        track.appendChild(node);
        
        if (idx < stages.length - 1) {
            const conn = document.createElement("div");
            conn.className = "stage-connector";
            conn.style.flex = "1";
            conn.style.height = "2px";
            conn.style.background = "var(--border-light)";
            conn.style.minWidth = "15px";
            conn.style.maxWidth = "40px";
            conn.style.transition = "all 0.3s ease";
            track.appendChild(conn);
        }
    });
    
    document.getElementById("active-stage-label").innerText = "Ready to start";
    if (window.lucide) window.lucide.createIcons();
}

function updateActiveStageInVisualizer(activeStage, buildStatus) {
    const track = document.getElementById("pipeline-stages-track");
    if (!track) return;
    
    const jenkinsfile = document.getElementById("jenkinsfile-editor").value;
    const stages = extractPipelineStages(jenkinsfile);
    const activeIndex = stages.indexOf(activeStage);
    
    if (buildStatus === "SUCCESS") {
        document.getElementById("active-stage-label").innerText = "Pipeline Completed Successfully";
    } else {
        document.getElementById("active-stage-label").innerText = `Running: ${activeStage}`;
    }
    
    stages.forEach((stg, idx) => {
        const nodeId = `stage-node-${stg.replace(/[^a-zA-Z0-9]/g, '_')}`;
        const node = document.getElementById(nodeId);
        if (!node) return;
        
        const dot = node.querySelector(".stage-dot");
        
        if (idx < activeIndex) {
            dot.style.background = "#10b981";
            dot.style.borderColor = "#10b981";
            dot.style.boxShadow = "0 0 6px rgba(16,185,129,0.2)";
            node.style.color = "#10b981";
        } else if (idx === activeIndex) {
            if (buildStatus === "SUCCESS") {
                dot.style.background = "#10b981";
                dot.style.borderColor = "#10b981";
                dot.style.boxShadow = "0 0 6px rgba(16,185,129,0.2)";
                node.style.color = "#10b981";
            } else if (buildStatus === "FAILED") {
                dot.style.background = "#ef4444";
                dot.style.borderColor = "#ef4444";
                dot.style.boxShadow = "0 0 8px rgba(239,68,68,0.3)";
                node.style.color = "#ef4444";
                document.getElementById("active-stage-label").innerText = `Failed at: ${stg}`;
            } else {
                dot.style.background = "#f59e0b";
                dot.style.borderColor = "#f59e0b";
                dot.style.boxShadow = "0 0 10px rgba(245,158,11,0.4)";
                node.style.color = "#f59e0b";
            }
        } else {
            if (buildStatus === "SUCCESS") {
                dot.style.background = "#10b981";
                dot.style.borderColor = "#10b981";
                dot.style.boxShadow = "0 0 6px rgba(16,185,129,0.2)";
                node.style.color = "#10b981";
            } else {
                dot.style.background = "transparent";
                dot.style.borderColor = "var(--border-light)";
                dot.style.boxShadow = "none";
                node.style.color = "var(--text-muted)";
            }
        }
    });
}

function scanLogsForStages(logsText, buildStatus) {
    if (!logsText) return;
    
    const jenkinsfile = document.getElementById("jenkinsfile-editor").value;
    const stages = extractPipelineStages(jenkinsfile);
    if (stages.length === 0) return;
    
    let activeStage = null;
    stages.forEach(stg => {
        const escapedStg = stg.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex1 = new RegExp(`Entering\\s+stage\\s+['"]?` + escapedStg + `['"]?`, 'i');
        const regex2 = new RegExp(`\\[Pipeline\\]\\s+stage\\s+\\(?` + escapedStg + `\\)?`, 'i');
        
        if (regex1.test(logsText) || regex2.test(logsText)) {
            activeStage = stg;
        }
    });
    
    if (buildStatus === "SUCCESS") {
        activeStage = stages[stages.length - 1];
    }
    
    if (activeStage) {
        updateActiveStageInVisualizer(activeStage, buildStatus);
    }
}

async function loadEnvInTab() {
    const placeholder = document.getElementById("env-placeholder");
    const results = document.getElementById("env-results");
    
    const rawProjectName = document.getElementById("project-name").value;
    const deployMethod = document.getElementById("deployment-method")?.value || "";
    const envVal = document.getElementById("deployment-env")?.value || "";
    const activeJob = currentJobName || getSuffixedJobName(rawProjectName, deployMethod, envVal);
    
    if (!activeJob) {
        if (placeholder) placeholder.style.display = "flex";
        if (results) results.style.display = "none";
        return;
    }
    
    if (placeholder) placeholder.style.display = "none";
    if (results) results.style.display = "flex";
    
    const textarea = document.getElementById("env-tab-textarea");
    const filepathDisplay = document.getElementById("env-tab-filepath");
    
    textarea.value = "Loading environment configurations...";
    filepathDisplay.innerText = "Checking remote workspace...";
    
    try {
        const resp = await fetch(`/api/jenkins/env/${activeJob}`);
        if (resp.ok) {
            const data = await resp.json();
            textarea.value = data.content;
            filepathDisplay.innerText = data.filepath;
        } else {
            showToast("Failed to fetch environment file.");
        }
    } catch (e) {
        console.error(e);
        showToast("Error checking remote environment configuration.");
    }
}

async function saveEnvFromTab() {
    const rawProjectName = document.getElementById("project-name").value;
    const deployMethod = document.getElementById("deployment-method")?.value || "";
    const envVal = document.getElementById("deployment-env")?.value || "";
    const activeJob = currentJobName || getSuffixedJobName(rawProjectName, deployMethod, envVal);
    if (!activeJob) return;
    
    const saveBtn = document.getElementById("save-env-tab-btn");
    const originalText = saveBtn.innerHTML;
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon"></i> Saving...`;
    if (window.lucide) window.lucide.createIcons();
    
    const content = document.getElementById("env-tab-textarea").value;
    
    try {
        const resp = await fetch(`/api/jenkins/env/${activeJob}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: content })
        });
        
        if (resp.ok) {
            const data = await resp.json();
            showToast("Remote .env file updated successfully!");
            document.getElementById("env-tab-filepath").innerText = data.filepath;
            
            const modalTextarea = document.getElementById("env-content-textarea");
            if (modalTextarea) modalTextarea.value = content;
        } else {
            const err = await resp.json();
            showToast("Failed to update .env: " + (err.detail || "Error"));
        }
    } catch (e) {
        console.error(e);
        showToast("Error saving environment configurations.");
    } finally {
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
    }
}

function updateGlobalBuildBadge(status, buildNumber) {
    const badge = document.getElementById("global-build-badge");
    if (!badge) return;
    
    if (!status || status === "Idle") {
        badge.style.display = "none";
        return;
    }
    
    badge.style.display = "inline-flex";
    badge.innerText = `Build #${buildNumber || '--'}: ${status}`;
    
    if (status === "RUNNING") {
        badge.style.background = "rgba(59, 130, 246, 0.15)";
        badge.style.color = "#3b82f6";
        badge.style.border = "1px solid rgba(59, 130, 246, 0.3)";
        badge.style.boxShadow = "0 0 8px rgba(59, 130, 246, 0.2)";
    } else if (status === "SUCCESS") {
        badge.style.background = "rgba(16, 185, 129, 0.15)";
        badge.style.color = "#10b981";
        badge.style.border = "1px solid rgba(16, 185, 129, 0.3)";
        badge.style.boxShadow = "none";
    } else if (status === "FAILED") {
        badge.style.background = "rgba(239, 68, 68, 0.15)";
        badge.style.color = "#ef4444";
        badge.style.border = "1px solid rgba(239, 68, 68, 0.3)";
        badge.style.boxShadow = "none";
    } else {
        badge.style.background = "rgba(245, 158, 11, 0.15)";
        badge.style.color = "#f59e0b";
        badge.style.border = "1px solid rgba(245, 158, 11, 0.3)";
        badge.style.boxShadow = "none";
    }
}

async function retryFailureDiagnosis() {
    const retryBtn = document.getElementById("retry-diagnosis-btn");
    const spinIcon = retryBtn ? retryBtn.querySelector(".lucide-refresh-cw") : null;
    
    if (retryBtn) retryBtn.disabled = true;
    if (spinIcon) spinIcon.classList.add("spin-icon");
    
    showToast("Retrying AI Failure Diagnosis...");
    addTerminalLine("[AI Agent] Retrying failure analysis...", "system-msg");
    
    const activeScript = document.getElementById("jenkinsfile-editor").value;
    try {
        await runFailureDiagnosis(rawLogText, activeScript);
    } catch (e) {
        console.error(e);
    } finally {
        if (retryBtn) retryBtn.disabled = false;
        if (spinIcon) spinIcon.classList.remove("spin-icon");
    }
}

function syncExposePorts(val) {
    const p1 = document.getElementById("docker-expose-port");
    const p2 = document.getElementById("docker-expose-port-results");
    if (p1) p1.value = val;
    if (p2) p2.value = val;
}

function getSuffixedJobName(projectName, deployMethod, envVal) {
    const cleanedName = projectName.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-');
    if (!deployMethod || deployMethod === "No Deployment" || !envVal) {
        return cleanedName;
    }
    
    const suffix = `-${envVal}`;
    if (cleanedName.endsWith(suffix)) {
        return cleanedName;
    }
    
    const suffixes = ["-dev", "-qa", "-prod"];
    for (const s of suffixes) {
        if (cleanedName.endsWith(s)) {
            return cleanedName.slice(0, -s.length) + suffix;
        }
    }
    
    return `${cleanedName}${suffix}`;
}

async function analyzeRepository() {
    const repoUrl = document.getElementById("repo-url").value.trim();
    const branch = document.getElementById("git-branch")?.value.trim() || "main";
    const scanBtn = document.getElementById("btn-scan-repo");
    
    if (!repoUrl) {
        showToast("Please enter a Git Repository URL first.");
        return;
    }
    
    // Extract credentials if username and password/private key are entered in the UI
    let username = null;
    let password = null;
    let privateKey = null;
    
    const userEl = document.getElementById("new-creds-username");
    const secretEl = document.getElementById("new-creds-secret");
    if (userEl && secretEl) {
        const u = userEl.value.trim();
        const s = secretEl.value.trim();
        if (u && s) {
            username = u;
            if (s.startsWith("-----BEGIN") || s.startsWith("ssh-") || s.includes("\n")) {
                privateKey = s;
            } else {
                password = s;
            }
        }
    }
    
    const originalText = scanBtn.innerHTML;
    scanBtn.disabled = true;
    scanBtn.innerHTML = `<i data-lucide="loader-2" class="spin-icon" style="width: 14px; height: 14px; margin-right: 4px;"></i> Scanning...`;
    if (window.lucide) window.lucide.createIcons();
    
    try {
        const resp = await fetch("/api/jenkins/analyze-repo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                repo_url: repoUrl,
                branch: branch,
                username: username,
                password: password,
                private_key: privateKey
            })
        });
        
        if (resp.ok) {
            const result = await resp.json();
            
            // Auto-select Tech Stack
            triggerCardSelection("stack", result.tech_stack, "tech-stack");
            
            // Auto-select Build Tool
            triggerCardSelection("tool", result.build_tool, "build-tool");
            
            // Auto-select Deployment Method
            triggerCardSelection("deploy", result.deployment_method, "deployment-method");
            
            // Sync ports
            syncExposePorts(result.recommended_port);
            
            // Set deployment path if available
            if (result.deployment_path) {
                const pathSelect = document.getElementById("deployment-path-select");
                if (pathSelect) {
                    let optionExists = Array.from(pathSelect.options).some(opt => opt.value === result.deployment_path);
                    if (optionExists) {
                        pathSelect.value = result.deployment_path;
                        document.getElementById("custom-path-input-container").style.display = "none";
                    } else {
                        pathSelect.value = "custom";
                        const customInput = document.getElementById("custom-deployment-path");
                        if (customInput) customInput.value = result.deployment_path;
                        document.getElementById("custom-path-input-container").style.display = "flex";
                    }
                }
            }
            
            updateResolvedPathPreview();
            saveStateToLocalStorage();
            
            showToast(`Analysis Complete: Detected ${result.tech_stack} project running on port ${result.recommended_port}!`);
            
            addTerminalLine(`\n[AI Repository Scanner] Details:`, "system-msg");
            addTerminalLine(`- Tech Stack: ${result.tech_stack}`, "system-msg");
            addTerminalLine(`- Build Tool: ${result.build_tool}`, "system-msg");
            addTerminalLine(`- Deployment: ${result.deployment_method}`, "system-msg");
            addTerminalLine(`- Port: ${result.recommended_port}`, "system-msg");
            addTerminalLine(`- Recommendation: ${result.explanation}`, "system-msg");
        } else {
            const err = await resp.json().then(d => d.detail || "Analysis failed").catch(() => "Server error");
            showToast(`Repository analysis failed: ${err}`);
        }
    } catch (e) {
        console.error(e);
        showToast("Error communicating with repository analyzer.");
    } finally {
        scanBtn.disabled = false;
        scanBtn.innerHTML = originalText;
        if (window.lucide) window.lucide.createIcons();
    }
}

function triggerCardSelection(groupName, value, inputId) {
    const card = document.querySelector(`.select-card[data-group="${groupName}"][data-value="${value}"]`);
    if (card) {
        selectCard(card, inputId, value);
    } else {
        const input = document.getElementById(inputId);
        if (input) {
            input.value = value;
            if (groupName === "stack") handleStackChange(value);
            else if (groupName === "deploy") handleDeployChange(value);
        }
    }
}

let activeSecTab = "trivy";

function switchSecTab(tabName) {
    activeSecTab = tabName;
    const tabs = ["trivy", "sast", "dast"];
    tabs.forEach(t => {
        const btn = document.getElementById(`sec-tab-btn-${t}`);
        const content = document.getElementById(`sec-tab-content-${t}`);
        if (btn && content) {
            if (t === tabName) {
                btn.classList.add("active-file-tab", "primary-btn");
                btn.classList.remove("secondary-btn");
                content.style.display = "block";
            } else {
                btn.classList.remove("active-file-tab", "primary-btn");
                btn.classList.add("secondary-btn");
                content.style.display = "none";
            }
        }
    });
    saveStateToLocalStorage();
}

function parseAndDisplaySecurityAudit(logs) {
    if (!logs) return;
    
    let hasAnyScan = false;
    
    // ----------------- TRIVY CONTAINER SCAN -----------------
    const hasTrivy = logs.toLowerCase().includes("trivy image") || logs.includes("trivy");
    if (hasTrivy) {
        hasAnyScan = true;
        const trivyBadge = document.getElementById("sec-badge-trivy");
        const trivyTableSec = document.getElementById("trivy-table-section");
        const trivyBody = document.getElementById("trivy-vulnerabilities-body");
        const trivyRaw = document.getElementById("sec-raw-trivy");
        
        // Extract raw Trivy segment
        let trivyLogSegment = "";
        const lines = logs.split("\n");
        let capturing = false;
        for (let line of lines) {
            if (line.toLowerCase().includes("trivy image") || line.includes("trivy ")) {
                capturing = true;
            }
            if (capturing) {
                trivyLogSegment += line + "\n";
                // stop if next stage or end
                if (line.includes("[Pipeline]") && !line.includes("trivy") && trivyLogSegment.split("\n").length > 10) {
                    if (line.includes("sh") || line.includes("stage") || line.includes("echo")) {
                        capturing = false;
                    }
                }
            }
        }
        
        if (!trivyLogSegment) {
            trivyLogSegment = "Trivy scan started or queued...";
        }
        
        if (trivyRaw) {
            trivyRaw.textContent = trivyLogSegment.trim();
        }
        
        // Try parsing Trivy summary
        const summaryMatch = logs.match(/Total:\s*(\d+)\s*\((.*?)\)/i);
        if (summaryMatch) {
            const totalVal = parseInt(summaryMatch[1], 10);
            const detailStr = summaryMatch[2];
            
            if (trivyBadge) {
                if (totalVal > 0) {
                    const isRisk = detailStr.includes("HIGH: [1-9]") || detailStr.match(/HIGH:\s*[1-9]/) || detailStr.match(/CRITICAL:\s*[1-9]/);
                    if (isRisk) {
                        trivyBadge.className = "badge danger-badge";
                        trivyBadge.textContent = "Vulnerable";
                    } else {
                        trivyBadge.className = "badge warning-badge";
                        trivyBadge.textContent = "Warnings";
                    }
                } else {
                    trivyBadge.className = "badge success-badge";
                    trivyBadge.textContent = "Passed";
                }
            }
            
            if (trivyBody && trivyTableSec) {
                trivyTableSec.style.display = "block";
                trivyBody.innerHTML = "";
                const parts = detailStr.split(",");
                parts.forEach(p => {
                    const kv = p.split(":");
                    if (kv.length === 2) {
                        const sev = kv[0].trim();
                        const cnt = parseInt(kv[1].trim(), 10);
                        if (cnt > 0) {
                            const tr = document.createElement("tr");
                            tr.innerHTML = `<td style="padding: 0.15rem 0.5rem; font-weight:600; color:${sev === 'CRITICAL' || sev === 'HIGH' ? 'var(--danger)' : 'var(--warning)'};">${sev}</td><td style="padding: 0.15rem 0.5rem; font-weight:700;">${cnt}</td>`;
                            trivyBody.appendChild(tr);
                        }
                    }
                });
                if (trivyBody.children.length === 0) {
                    trivyBody.innerHTML = `<tr><td colspan="2" style="padding:0.25rem 0.5rem; color:var(--text-muted);">No vulnerabilities found.</td></tr>`;
                }
            }
        } else {
            if (trivyBadge && logs.includes("Finished: SUCCESS")) {
                trivyBadge.className = "badge success-badge";
                trivyBadge.textContent = "Passed";
            } else if (trivyBadge) {
                trivyBadge.className = "badge secondary-badge";
                trivyBadge.textContent = "Scanning...";
            }
        }
    }
    
    // ----------------- SAST & SECRETS SCAN -----------------
    const hasSast = logs.toLowerCase().includes("sast") || logs.includes("npm audit") || logs.includes("trufflehog");
    if (hasSast) {
        hasAnyScan = true;
        const sastBadge = document.getElementById("sec-badge-sast");
        const sastTableSec = document.getElementById("sast-table-section");
        const sastBody = document.getElementById("sast-vulnerabilities-body");
        const sastRaw = document.getElementById("sec-raw-sast");
        
        let sastLogSegment = "";
        const lines = logs.split("\n");
        let capturing = false;
        for (let line of lines) {
            if (line.toLowerCase().includes("npm audit") || line.toLowerCase().includes("trufflehog") || line.toLowerCase().includes("sast")) {
                capturing = true;
            }
            if (capturing) {
                sastLogSegment += line + "\n";
                if (line.includes("[Pipeline]") && !line.toLowerCase().includes("audit") && !line.toLowerCase().includes("trufflehog") && sastLogSegment.split("\n").length > 10) {
                    if (line.includes("sh") || line.includes("stage") || line.includes("echo")) {
                        capturing = false;
                    }
                }
            }
        }
        if (sastRaw) {
            sastRaw.textContent = sastLogSegment.trim() || "SAST scan started or queued...";
        }
        
        const auditMatch = logs.match(/found\s*(\d+)\s*vulnerabilit[yies]+/i);
        const secretsMatch = logs.match(/found\s*(\d+)\s*secret[s]+/i);
        
        let sastVuls = 0;
        let findingsList = [];
        
        if (auditMatch) {
            sastVuls += parseInt(auditMatch[1], 10);
            findingsList.push({ name: "Dependency Vulnerabilities", count: parseInt(auditMatch[1], 10) });
        }
        if (secretsMatch) {
            sastVuls += parseInt(secretsMatch[1], 10);
            findingsList.push({ name: "Leaked Secrets / Credentials", count: parseInt(secretsMatch[1], 10) });
        }
        
        if (sastBadge) {
            if (sastVuls > 0) {
                sastBadge.className = "badge danger-badge";
                sastBadge.textContent = "Vulnerable";
            } else if (logs.includes("Finished: SUCCESS")) {
                sastBadge.className = "badge success-badge";
                sastBadge.textContent = "Passed";
            } else {
                sastBadge.className = "badge secondary-badge";
                sastBadge.textContent = "Scanning...";
            }
        }
        
        if (sastBody && sastTableSec) {
            sastTableSec.style.display = "block";
            sastBody.innerHTML = "";
            findingsList.forEach(f => {
                const tr = document.createElement("tr");
                tr.innerHTML = `<td style="padding: 0.15rem 0.5rem; font-weight:600; color:var(--warning);">${f.name}</td><td style="padding: 0.15rem 0.5rem; font-weight:700; color:var(--danger);">${f.count}</td>`;
                sastBody.appendChild(tr);
            });
            if (findingsList.length === 0) {
                sastBody.innerHTML = `<tr><td colspan="2" style="padding:0.25rem 0.5rem; color:var(--text-muted);">No vulnerabilities or secrets detected.</td></tr>`;
            }
        }
    }
    
    // ----------------- DAST WEB SCAN -----------------
    const hasDast = logs.toLowerCase().includes("dast") || logs.includes("owasp") || logs.includes("zap") || logs.includes("nikto");
    if (hasDast) {
        hasAnyScan = true;
        const dastBadge = document.getElementById("sec-badge-dast");
        const dastTableSec = document.getElementById("dast-table-section");
        const dastBody = document.getElementById("dast-vulnerabilities-body");
        const dastRaw = document.getElementById("sec-raw-dast");
        
        let dastLogSegment = "";
        const lines = logs.split("\n");
        let capturing = false;
        for (let line of lines) {
            if (line.toLowerCase().includes("dast") || line.toLowerCase().includes("zap") || line.toLowerCase().includes("nikto")) {
                capturing = true;
            }
            if (capturing) {
                dastLogSegment += line + "\n";
                if (line.includes("[Pipeline]") && !line.toLowerCase().includes("dast") && dastLogSegment.split("\n").length > 10) {
                    if (line.includes("sh") || line.includes("stage") || line.includes("echo")) {
                        capturing = false;
                    }
                }
            }
        }
        if (dastRaw) {
            dastRaw.textContent = dastLogSegment.trim() || "DAST Web audit started or queued...";
        }
        
        let dastPassed = logs.includes("HTTP/1.1 200 OK") || logs.includes("200 OK") || logs.includes("Nikto 0 errors");
        if (dastBadge) {
            if (dastPassed) {
                dastBadge.className = "badge success-badge";
                dastBadge.textContent = "Passed";
            } else if (logs.includes("Finished: SUCCESS")) {
                dastBadge.className = "badge success-badge";
                dastBadge.textContent = "Passed";
            } else {
                dastBadge.className = "badge secondary-badge";
                dastBadge.textContent = "Scanning...";
            }
        }
        
        if (dastBody && dastTableSec) {
            dastTableSec.style.display = "block";
            dastBody.innerHTML = "";
            const tr = document.createElement("tr");
            tr.innerHTML = `<td style="padding: 0.15rem 0.5rem; font-weight:600;">Dynamic Endpoint Response</td><td style="padding: 0.15rem 0.5rem; font-weight:700; color:${dastPassed ? '#34d399' : 'var(--warning)'};">${dastPassed ? '200 OK (Clean)' : 'Checking/Timeout'}</td>`;
            dastBody.appendChild(tr);
        }
    }
    
    // Toggle security tab display (new dedicated tab)
    const securityPlaceholder = document.getElementById("security-placeholder");
    const securityResults    = document.getElementById("security-results");
    const securityTabBadge   = document.getElementById("security-tab-badge");

    if (hasAnyScan) {
        if (securityPlaceholder) securityPlaceholder.style.display = "none";
        if (securityResults)    { securityResults.style.display = "block"; }

        // Light up the red dot on the Security Audit tab button
        if (securityTabBadge) securityTabBadge.style.display = "block";

        // Set global header badge
        const globalBadge = document.getElementById("audit-global-badge");
        if (globalBadge) {
            const badges = [
                document.getElementById("sec-badge-trivy")?.textContent,
                document.getElementById("sec-badge-sast")?.textContent,
                document.getElementById("sec-badge-dast")?.textContent
            ];
            if (badges.includes("Vulnerable")) {
                globalBadge.className = "badge danger-badge";
                globalBadge.textContent = "Vulnerable";
            } else if (badges.includes("Warnings")) {
                globalBadge.className = "badge warning-badge";
                globalBadge.textContent = "Warnings";
            } else if (badges.includes("Scanning...")) {
                globalBadge.className = "badge secondary-badge";
                globalBadge.textContent = "Scanning...";
            } else {
                globalBadge.className = "badge success-badge";
                globalBadge.textContent = "Passed";
            }
        }
    } else {
        if (securityPlaceholder) securityPlaceholder.style.display = "";
        if (securityResults)    securityResults.style.display = "none";
        if (securityTabBadge)   securityTabBadge.style.display = "none";
    }
}

// Upload .env file from Env Tab
async function uploadEnvFile(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const rawProjectName = document.getElementById("project-name").value;
    const deployMethod = document.getElementById("deployment-method")?.value || "";
    const envVal = document.getElementById("deployment-env")?.value || "";
    const activeJob = currentJobName || getSuffixedJobName(rawProjectName, deployMethod, envVal);
    if (!activeJob) {
        showToast("Please generate or load a job first.");
        return;
    }
    
    showToast("Reading .env file...");
    
    const reader = new FileReader();
    reader.onload = async function(e) {
        const content = e.target.result;
        
        // Update the textarea immediately
        const textarea = document.getElementById("env-tab-textarea");
        if (textarea) textarea.value = content;
        
        // Save it to the server
        try {
            const resp = await fetch(`/api/jenkins/env/${activeJob}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content: content })
            });
            
            if (resp.ok) {
                const data = await resp.json();
                showToast(".env file uploaded & injected into container!");
                document.getElementById("env-tab-filepath").innerText = data.filepath;
                
                const modalTextarea = document.getElementById("env-content-textarea");
                if (modalTextarea) modalTextarea.value = content;
            } else {
                const err = await resp.json();
                showToast("Failed to save uploaded env: " + (err.detail || "Error"));
            }
        } catch (err) {
            console.error(err);
            showToast("Error saving uploaded env file.");
        }
    };
    reader.readAsText(file);
    event.target.value = "";
}

// Upload .env file from Env Modal
async function uploadEnvFileModal(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    if (!currentJobName) {
        showToast("Please generate or load a job first.");
        return;
    }
    
    showToast("Reading .env file...");
    
    const reader = new FileReader();
    reader.onload = async function(e) {
        const content = e.target.result;
        
        // Update the modal textarea immediately
        const textarea = document.getElementById("env-content-textarea");
        if (textarea) textarea.value = content;
        
        // Save it to the server
        try {
            const resp = await fetch(`/api/jenkins/env/${currentJobName}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content: content })
            });
            
            if (resp.ok) {
                const data = await resp.json();
                showToast(".env file uploaded and saved to remote workspace!");
                document.getElementById("env-file-path-display").innerText = data.filepath;
                
                const tabTextarea = document.getElementById("env-tab-textarea");
                if (tabTextarea) tabTextarea.value = content;
            } else {
                const err = await resp.json();
                showToast("Failed to save uploaded env: " + (err.detail || "Error"));
            }
        } catch (err) {
            console.error(err);
            showToast("Error saving uploaded env file.");
        }
    };
    reader.readAsText(file);
    event.target.value = "";
}
