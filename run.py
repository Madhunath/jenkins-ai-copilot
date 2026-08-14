import uvicorn

if __name__ == "__main__":
    print("Starting AI DevOps Copilot server...")
    uvicorn.run("app.main:app", host="0.0.0.0", port=5000, reload=True)

