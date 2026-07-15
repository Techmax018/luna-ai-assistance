import os
from dotenv import load_dotenv
from pathlib import Path
load_dotenv(Path('/home/maxsdevs/Documents/LunaInterface/.env'))
from google import genai
from google.genai import types
import asyncio

c = genai.Client(api_key=os.getenv('GEMINI_API_KEY',''))

async def test():
    # Live models only support AUDIO output
    config = types.LiveConnectConfig(
        response_modalities=["AUDIO"],
        output_audio_transcription=types.AudioTranscriptionConfig(),
        input_audio_transcription=types.AudioTranscriptionConfig(),
    )
    async with c.aio.live.connect(
        model="models/gemini-3.1-flash-live-preview",
        config=config
    ) as session:
        print("CONNECTED OK - AUDIO mode")
        await session.send_realtime_input(text="Say hello")
        async for resp in session.receive():
            if resp.server_content:
                sc = resp.server_content
                if sc.output_transcription:
                    print("Transcript:", sc.output_transcription.text)
                if sc.turn_complete:
                    print("Turn complete")
                    break
            if resp.tool_call:
                print("Tool call:", resp.tool_call)

asyncio.run(test())
