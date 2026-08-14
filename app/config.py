import os
import json
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()

CONFIG_FILE = Path(__file__).parent.parent / "config.json"

def get_config():
    """Loads config, prioritizing environment variables (.env) over config.json."""
    config = {
        "gemini_api_key": "",
        "jenkins_url": "",
        "jenkins_user": "",
        "jenkins_token": ""
    }
    
    # 1. Load persisted local config if it exists
    if CONFIG_FILE.exists():
        try:
            with open(CONFIG_FILE, "r") as f:
                local_data = json.load(f)
                for key in config:
                    if key in local_data and local_data[key]:
                        config[key] = local_data[key]
        except Exception as e:
            print(f"Error loading config.json: {e}")

    # 2. Environment variables (.env) take HIGHEST priority if provided
    env_gemini = os.getenv("GEMINI_API_KEY", "").strip()
    env_url = os.getenv("JENKINS_URL", "").strip()
    env_user = os.getenv("JENKINS_USER", "").strip()
    env_token = os.getenv("JENKINS_TOKEN", "").strip()

    if env_gemini:
        config["gemini_api_key"] = env_gemini
    if env_url:
        config["jenkins_url"] = env_url
    if env_user:
        config["jenkins_user"] = env_user
    if env_token:
        config["jenkins_token"] = env_token
            
    return config

def save_config(new_config):
    """Saves new config details locally to config.json atomically."""
    data_to_save = {
        "gemini_api_key": new_config.get("gemini_api_key", ""),
        "jenkins_url": new_config.get("jenkins_url", ""),
        "jenkins_user": new_config.get("jenkins_user", ""),
        "jenkins_token": new_config.get("jenkins_token", "")
    }
    try:
        tmp_file = CONFIG_FILE.with_suffix(".tmp")
        with open(tmp_file, "w") as f:
            json.dump(data_to_save, f, indent=4)
        os.replace(tmp_file, CONFIG_FILE)
        return True
    except Exception as e:
        print(f"Error saving config.json: {e}")
        return False
