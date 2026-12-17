#!/usr/bin/env python3
"""ming-image-worker — Ming-Image-0.2-Design 한 모델만 띄우는 일꾼. qwen-image-server.py(8093)가 필요할 때 띄우고 내린다.

[WHY 2026-12-09] 사용자 «ming image 0.2 도 설치해서 모델 선택해서 생성». Ming 추론 코드는 transformers==4.57 을 고정하는데
  Qwen-Image·MiniMax-H3 는 transformers 5.x(diffusers main)를 쓴다 ⇒ 한 venv 에 못 둔다. 그래서 따로 된 venv(~/ming-venv)의
  별도 프로세스다. 바깥(스튜디오)은 이 일꾼을 모른다 — 8093 이 model="ming" 요청을 127.0.0.1:8094 로 넘긴다.
🔑 메모리: MLLM 34GB + DiT 12GB + 커넥터 3GB(bf16). 주 서버가 다른 그림 모델을 내린 뒤에만 이 일꾼을 띄운다.
⚖ 라이선스 = MIT.

배치: ~/qwen-image/ming-image-worker.py (`hosts/image-sync`). 코드 = ~/image-models/ming-code(github inclusionAI/Ming-Image),
  가중치 = ~/image-models/Ming-Image-0.2-Design. 환경 = ~/ming-venv: torch 2.14.1+cu130(저장소 고정판 2.4 는 이 GPU(aarch64 · CUDA 13)에서 못 돈다) ·
  transformers==4.57.1 · diffusers==0.36.0 · accelerate · safetensors · fastapi · uvicorn. transformer-engine 은 빼고 깐다 —
  코드가 없으면 RMSNorm 대체를 쓰도록 되어 있다(qwen2_5_vit.py).
"""
import argparse
import base64
import io
import os
import sys
import threading
import time

CODE_DIR = os.path.expanduser(os.environ.get("MING_CODE_DIR", "~/image-models/ming-code"))
MODEL_DIR = os.path.expanduser(os.environ.get("MING_MODEL_DIR", "~/image-models/Ming-Image-0.2-Design"))
PORT = int(os.environ.get("MING_PORT", "8094"))
sys.path.insert(0, CODE_DIR)

# [WHY 2026-12-09] torch 2.14 는 일부 연산(bmm 외적 등)을 Triton 커널로 돌리는데, 그 첫 호출이 gcc 로 드라이버를 빌드하며 Python.h 를 찾는다 —
#   gpu1 엔 python3.12-dev 가 없어 Ming 첫 생성이 500 으로 죽었다(실측). 공식 스위치로 끈다(기본 aten 커널로 돈다). torch 를 import 하기 전에.
os.environ.setdefault("TORCH_DISABLE_NATIVE_JIT", "1")

import torch  # noqa: E402
import uvicorn  # noqa: E402
from fastapi import FastAPI, HTTPException  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402

app = FastAPI()
_lock = threading.Lock()
_state: dict = {}


def _load():
    if "model" in _state:
        return _state
    from pathlib import Path

    import infer  # Ming 저장소의 CLI 모듈 — 적재·생성 함수를 그대로 쓴다(바꿔 쓰면 체크포인트 계약이 어긋난다)

    t0 = time.time()
    args = argparse.Namespace(dtype="bfloat16", attn_implementation="eager", device="cuda:0",
                              device_map="none", num_gpus=1, processor=None)
    model, processor = infer.load_model_and_processor(Path(MODEL_DIR), args)
    model.eval()
    _state.update(model=model, processor=processor, profile=infer.load_checkpoint_capabilities(Path(MODEL_DIR)), infer=infer)
    print(f"ming loaded in {time.time() - t0:.1f}s", flush=True)
    return _state


class GenReq(BaseModel):
    prompt: str = Field(min_length=1, max_length=20000)
    width: int = 1024
    height: int = 1024
    seed: int


@app.get("/health")
def health():
    return {"ok": True, "loaded": "model" in _state}


@app.post("/generate")
def generate(req: GenReq):
    with _lock:
        t0 = time.time()
        s = _load()
        t1 = time.time()
        infer = s["infer"]
        try:
            sampling = s["profile"].resolve_sampling_parameters(steps=None, cfg=None)
            imgs = infer.run_generation(
                s["model"], s["processor"], s["profile"], task="text-to-image", prompt=req.prompt, input_image=None,
                resolution=None, width=req.width, height=req.height, sampling=sampling, seed=req.seed,
                num_layers=1, dtype=torch.bfloat16)
        except ValueError as e:  # 비율 1:4~4:1 밖 등 — 입력 오류
            raise HTTPException(400, str(e)) from e
        finally:
            torch.cuda.empty_cache()
        img = imgs[0]
        buf = io.BytesIO()
        img.save(buf, format="PNG")  # 주 서버가 요청 형식(WebP 등)으로 다시 싼다
        t2 = time.time()
    return {"png": base64.b64encode(buf.getvalue()).decode(), "width": img.width, "height": img.height,
            "load_ms": int((t1 - t0) * 1000), "gen_ms": int((t2 - t1) * 1000)}


if __name__ == "__main__":
    # 🔒 127.0.0.1 만 — 주 서버만 부른다
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
