import os
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv(Path(__file__).parent / ".env")

api_key = os.getenv("OPENROUTER_API_KEY", "")
if not api_key or api_key == "your-openrouter-api-key-here":
    raise SystemExit("Set OPENROUTER_API_KEY in .env before listing models.")

response = httpx.get(
    "https://openrouter.ai/api/v1/models",
    headers={
        "Authorization": f"Bearer {api_key}",
        "HTTP-Referer": "http://localhost",
        "X-Title": "Ubuntu Desktop Assistant",
    },
    timeout=30,
)
response.raise_for_status()

for model in response.json().get("data", []):
    model_id = model.get("id")
    if model_id:
        print(model_id)
