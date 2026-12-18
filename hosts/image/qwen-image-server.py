#!/usr/bin/env python3
"""qwen-image-server — gpu1 에서 그림 모델 셋(Qwen-Image · MiniMax-H3-Image · Ming-Image)을 HTTP 하나로 내준다. 스튜디오 /image 가 부른다.

[WHY 2026-12-09] 사용자 «Qwen-Image 2.1 을 gpu1 에 올려 스튜디오에서» → 같은 날 «미니맥스 h3 image 와 ming image 0.2 도 설치해서
  모델 선택해서 생성». 요청의 model 로 고른다(없으면 qwen = 옛 스튜디오 호환).
  qwen = Qwen-Image-2.1-Turbo(7B 생성부 · 8 단계 · 편집 참조 ≤10) · h3 = MiniMax-H3-Image(33B DiT · 6 단계 · 편집 참조 ≤16) ·
  ming = Ming-Image-0.2-Design(6B DiT · 12 단계 · 디자인·글자 · 편집 없음 — 별도 venv 일꾼 ming-image-worker.py 를 띄워 넘긴다).
[WHY 2026-12-18] 사용자 «고정 서비스로 띄우지 말고 머신 쪽 AI 모델 리스트에 추가 · Video 탭에서 영상 생성» ⇒ video = MiniMax-H3 영상 판
  (FL2VA · 글/첫·끝 프레임 → 소리 붙은 영상)을 ComfyUI(~/ComfyUI · 별도 venv)로 돌린다. ComfyUI 는 Ming 일꾼처럼 이 서버의 자식이다 —
  «AI 모델»에서 올리기 = ComfyUI 띄우기 · 내리기 = 끄기 · 유휴 IDLE_UNLOAD 뒤 저절로 내려간다. 한 편에 수 분 ⇒ /video/* 는 잡(id)으로 받고
  화면이 상태를 물어 온다(/video/jobs/<id> → 끝나면 /file 로 mp4). 설치 = hosts/image/comfy-video-setup.sh.
  h3c = 같은 ComfyUI 로 그리는 H3-Image(+LoRA) — /generate 의 model 하나(아래 H3C). 영상↔그림이 바뀔 때 ComfyUI 메모리를 비운다.
🔑 메모리: gpu1 은 배치 잡·Basalt 와 통합 메모리 121GB 를 나눠 쓴다 ⇒ ① 다른 모델을 부르면 가용 메모리가 그 모델의 need_gb 이상일 때만
  지금 것을 둔 채 같이 올리고, 모자라면 다른 그림 모델을 오래 안 쓴 것부터 내려 자리를 만든다(사용자 2026-12-09 «메모리가 충분하면 기존
  모델을 내리지 말고») ② 처음 요청에 올리고 모델마다 유휴 IDLE_UNLOAD 초 뒤 내린다 ③ 다른 그림 모델을 다 내려도 모자라면 503 으로
  거절한다 — 통합 메모리에서 OOM 이 나면 커널이 배치 잡을 죽일 수 있다(그쪽이 더 비싸다). 그리기는 여전히 한 번에 한 장(_lock).
  🔑 H3 는 bf16 그대로면 DiT 66GB + 텍스트 인코더 67GB = 133GB 로 들어가지 않는다 ⇒ 올리면서 블록 안 Linear 를 int8(출력 채널별 척도,
  가중치만)로 줄이고, 텍스트 인코더(Qwen3-VL 64층)는 H3 가 읽는 hidden_states[50] 까지만 쓰므로 51층으로 자른다. CPU 오프로드는
  통합 메모리에서 총량을 줄이지 못해 쓰지 않는다.
🔒 127.0.0.1 에만 묶는다(밖으로 열면 아무나 쓴다) — 맥 스튜디오는 ssh 터널, 웹 스튜디오는 Cloudflare Access 로만 닿는다.
⚖ 라이선스: Qwen-Image = Qwen Research License(비상업) · H3 = MiniMax-H3-Image Community License(연 매출 100만 달러 초과·제3자
  호스팅은 서면 허가 · EU·영국·한국·미국 밖 지역 한정) · Ming = MIT. 사용자에게 알리고 올렸다.

배치: 이 파일 → gpu1 ~/qwen-image/server.py, ming-image-worker.py → ~/qwen-image/ming-image-worker.py (`hosts/image-sync`).
  gpu1 의 대상 저장소 체크아웃을 쓰지 않는다 — 그 HEAD 에는 잡 대기열의 잡이 묶여 있어 옮기면 대기 잡이 멈춘다.
환경(gpu1 ~/qwen-image-venv · aarch64 · CUDA 13): torch·torchvision(cu130) · transformers>=5.17 · accelerate · pillow ·
  fastapi · uvicorn · diffusers(git main — QwenImage21Pipeline · MiniMaxH3Image 모듈러 파이프라인).
  ⚠ torchvision 이 빠지면 텍스트 인코더의 Qwen3VL 프로세서가 ImportError 로 죽는다(실측 2026-12-09).
가중치: ~/qwen-image/Qwen-Image-2.1-Turbo(32.5GB) · ~/image-models/MiniMax-H3-Image(text_encoder + transformer_diffusers +
  vae_diffusers + 설정, 136GB) · ~/image-models/Ming-Image-0.2-Design(53GB).
"""
import base64
import gc
import io
import json
import os
import subprocess
import threading
import time
import urllib.error
import urllib.request

# [WHY 2026-12-09] torch 2.14 는 일부 연산(bmm 외적 등)을 Triton 커널로 돌리는데, 그 첫 호출이 gcc 로 드라이버를 빌드하며 Python.h 를 찾는다 —
#   gpu1 엔 python3.12-dev 가 없어 Ming 첫 생성이 500 으로 죽었다(실측). 공식 스위치로 끈다(기본 aten 커널로 돈다). torch 를 import 하기 전에.
os.environ.setdefault("TORCH_DISABLE_NATIVE_JIT", "1")

import torch
from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field
import uvicorn

QWEN_DIR = os.path.expanduser(os.environ.get("QWEN_IMAGE_DIR", "~/qwen-image/Qwen-Image-2.1-Turbo"))
H3_DIR = os.path.expanduser(os.environ.get("H3_IMAGE_DIR", "~/image-models/MiniMax-H3-Image"))
MING_PY = os.path.expanduser("~/ming-venv/bin/python")
# [WHY 2026-12-10] 배치 이름 = 저장소 이름(`ming-image-worker.py`) — 다르면 `bin/audit-script-anchors` 가 «없는 경로»로 배포를 막는다.
MING_WORKER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ming-image-worker.py")
MING_PORT = 8094
COMFY_DIR = os.path.expanduser(os.environ.get("COMFY_DIR", "~/ComfyUI"))
COMFY_PY = os.path.join(COMFY_DIR, ".venv", "bin", "python")
COMFY_PORT = 8188
COMFY_URL = f"http://127.0.0.1:{COMFY_PORT}"
# 영상 판 파일(ComfyUI/models/ 아래 · Comfy-Org/MiniMax-H3 의 ComfyUI 묶음 — 공식 T2V 템플릿과 같은 고름)
VIDEO_FILES = {
    "dit": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",  # 21GB · AdaLN 가지를 뺀 추론용
    "te": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",  # 15.7GB
    "vvae": "minimax_h3_video_vae_int8_convrot.safetensors",
    "avae": "minimax_h3_audio_vae_fp32.safetensors",
    "turbo": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",  # 켜면 8 단계
}
# [WHY 2026-12-18] 사용자 «H3-Image + LoRA 를 Image 탭에» — h3c = H3-Image 를 ComfyUI(위 «video» 자식)로 그린다. diffusers 판(h3)은
#   LoRA 를 못 받는다(올릴 때 Linear 를 int8 로 바꾼다). 영상 LoRA 도 구조가 같아(소리 층 2개만 빠짐) 붙는다 — 실측 2026-12-18.
#   텍스트 인코더는 영상 판과 같은 파일(H3 텍스트 인코더 그대로). 6 단계 · CFG 1 · euler/simple = CFG 증류 체크포인트 고정값(공식 템플릿).
H3C = {"label": "MiniMax-H3-Image + LoRA (ComfyUI)", "max_refs": 16}
IMAGE_FILES = {"dit": "minimax_h3_image_pruned_int8_convrot.safetensors", "vae": "minimax_h3_image_vae_fp16.safetensors"}
PORT = int(os.environ.get("QWEN_IMAGE_PORT", "8093"))
IDLE_UNLOAD = int(os.environ.get("QWEN_IMAGE_IDLE_UNLOAD", "300"))
# [WHY 2026-12-09] 사용자 «QHD(2560×1440)·DQHD(5120×1440) 포맷도» ⇒ 긴 변 상한 2560 → 5120. 대신 넓이 상한을 DQHD(7.4MP)로 둔다 —
#   변 길이보다 넓이(토큰 수)가 메모리·시간을 정한다(Qwen README 예시 최대 1696×2528 = 4.3MP).
MAX_SIDE = 5120
MAX_AREA = 5120 * 1440

# need_gb = 올리기 전에 있어야 할 가용 메모리(올린 뒤 생성 정점 + 여유). 모자라면 올리지 않는다(위 🔑③).
MODELS = {
    "qwen": {"label": "Qwen-Image 2.1 Turbo", "max_refs": 10, "need_gb": 40},
    "h3": {"label": "MiniMax-H3-Image", "max_refs": 16, "need_gb": 70},
    "ming": {"label": "Ming-Image 0.2 Design", "max_refs": 0, "need_gb": 62},  # 1024² 정점 55GB(실측)
    # 가중치는 첫 편에 올라간다(띄우기만 하면 ~1GB) — 864×480·2초 한 편 정점 38GB(실측 2026-12-18) + 여유
    "video": {"label": "ComfyUI — H3 Video · H3-Image+LoRA", "max_refs": 0, "need_gb": 45},
}
CHILD = ("ming", "video")  # 자식 프로세스로 도는 모델 — 크기 = 그 pid 의 GPU 사용량 · 내리기 = 프로세스 끄기

app = FastAPI()
_lock = threading.Lock()  # 한 번에 한 장 — GPU 하나를 두 요청이 나눠 쓰면 둘 다 느려지고 메모리가 두 배가 된다
# [WHY 2026-12-09] 한 모델(_active/_pipe) → 여러 모델(_pipes) — 위 🔑①. 줄 세우기·내리기 순서 = _last_used(오래 안 쓴 것부터).
_pipes: dict = {}  # 메모리에 있는 모델 → qwen·h3 = 파이프라인 · ming = 일꾼 Popen
_gb: dict[str, float] = {}  # 모델별 올린 크기(GB) — qwen·h3 는 한 프로세스라 nvidia-smi 로 못 가른다 ⇒ 올릴 때 memory_allocated 차이로 잰다
_last_used: dict[str, float] = {}
_active: str | None = None  # 마지막으로 그린(또는 그리는) 모델 — /health 의 active(옛 화면 호환)
_loading: str | None = None
_busy = False


def _mem_available_gb() -> float:
    with open("/proc/meminfo") as f:
        for line in f:
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) / 1024 / 1024
    return 0.0


# ── H3: 올리면서 int8 로 줄이는 적재기 ──────────────────────────────────────────────────────────────
class Int8Linear(torch.nn.Module):
    """가중치만 int8(출력 채널별 대칭 척도) · 계산은 bf16 으로 풀어서. 가중치 메모리를 bf16 의 절반으로."""

    def __init__(self, in_features: int, out_features: int, has_bias: bool):
        super().__init__()
        self.in_features, self.out_features = in_features, out_features
        # [WHY] 버퍼로 둔다 — 파라미터로 두면 model.dtype(첫 파라미터의 dtype)이 int8 로 읽혀 입력이 int8 로 캐스트된다
        self.register_buffer("qweight", None)
        self.register_buffer("wscale", None)
        self.bias = torch.nn.Parameter(torch.empty(out_features, device="meta"), requires_grad=False) if has_bias else None

    def set_weight(self, w: torch.Tensor):
        w = w.to("cuda", torch.float32)
        s = (w.abs().amax(dim=1, keepdim=True) / 127.0).clamp(min=1e-12)
        self.qweight = torch.round(w / s).clamp(-127, 127).to(torch.int8)
        self.wscale = s.to(torch.bfloat16)

    def forward(self, x):
        w = self.qweight.to(x.dtype) * self.wscale.to(x.dtype)
        return torch.nn.functional.linear(x, w, self.bias)


def _load_int8(model, folder: str, quant, skip=lambda k: False):
    """meta 로 만든 model 에 folder 의 safetensors 를 한 텐서씩 채운다 — quant(name) 인 Linear 는 Int8Linear 로 바꿔 끼운다.
    bf16 전체가 메모리에 한꺼번에 올라오지 않는다(텐서 하나씩 GPU 로 → 양자화 → 원본 해제). 빠진 것·남는 것은 소리 내 죽는다."""
    from accelerate.utils import set_module_tensor_to_device
    from safetensors import safe_open

    qmods = {}
    for name, mod in list(model.named_modules()):
        if isinstance(mod, torch.nn.Linear) and quant(name):
            parent, _, child = name.rpartition(".")
            q = Int8Linear(mod.in_features, mod.out_features, mod.bias is not None)
            setattr(model.get_submodule(parent) if parent else model, child, q)
            qmods[name] = q
    if not qmods:
        raise RuntimeError(f"{folder}: 양자화 대상 Linear 가 하나도 없다 — 이름 규칙이 어긋났다")
    known = set(model.state_dict().keys())
    files = sorted(f for f in os.listdir(folder) if f.endswith(".safetensors"))
    if not files:
        raise RuntimeError(f"{folder}: safetensors 가 없다")
    unused = []
    for fn in files:
        with safe_open(os.path.join(folder, fn), framework="pt", device="cpu") as f:
            for k in f.keys():
                if skip(k):
                    continue
                mod_name, _, leaf = k.rpartition(".")
                t = f.get_tensor(k)
                if mod_name in qmods and leaf == "weight":
                    qmods[mod_name].set_weight(t)
                elif k in known or (mod_name in qmods and leaf == "bias"):
                    set_module_tensor_to_device(model, k, "cuda", value=t, dtype=t.dtype)
                else:
                    unused.append(k)
                del t
    if unused:
        raise RuntimeError(f"{folder}: 모델에 없는 가중치 {len(unused)}개(예: {unused[:3]})")
    missing = [n for n, q in qmods.items() if q.qweight is None]
    missing += [n for n, p in model.named_parameters() if p.is_meta]
    if missing:
        raise RuntimeError(f"{folder}: 채워지지 않은 가중치 {len(missing)}개(예: {missing[:3]})")
    return model.to("cuda").eval()  # 비영속 버퍼(RoPE 등)는 CPU 에 만들어졌다


TE_LAYERS = 51  # H3 는 hidden_states[50](= 50번째 디코더층 출력)을 읽는다 — 파이프라인이 «층 수 > 50» 을 요구한다
DIT_BLOCKS = ("transformer_blocks.", "blocks.", "layers.", "single_transformer_blocks.")


def _load_h3():
    from accelerate import init_empty_weights
    from diffusers import MiniMaxH3ImageTransformer2DModel, ModularPipeline
    from transformers import AutoConfig, Qwen3VLForConditionalGeneration

    # DiT — 반복 블록 안 Linear 만 int8. 임베딩·시간·출력층(원본 FP32)과 context_embedder·token_refiner 는 원래 dtype
    #   (unsloth 실측: 그 둘까지 줄이면 LPIPS 0.140 → 0.161).
    tdir = os.path.join(H3_DIR, "transformer_diffusers")
    with init_empty_weights():
        dit = MiniMaxH3ImageTransformer2DModel.from_config(MiniMaxH3ImageTransformer2DModel.load_config(tdir))
    dit = _load_int8(dit, tdir, lambda n: n.startswith(DIT_BLOCKS))

    edir = os.path.join(H3_DIR, "text_encoder")
    cfg = AutoConfig.from_pretrained(edir)
    tc = cfg.text_config
    tc.num_hidden_layers = TE_LAYERS
    if getattr(tc, "layer_types", None):
        tc.layer_types = tc.layer_types[:TE_LAYERS]
    with init_empty_weights():
        te = Qwen3VLForConditionalGeneration._from_config(cfg, dtype=torch.bfloat16)

    def te_skip(k):  # 잘라 낸 51층 이후
        parts = k.split(".")
        return "language_model" in k and "layers" in parts and int(parts[parts.index("layers") + 1]) >= TE_LAYERS

    te = _load_int8(te, edir, lambda n: "language_model.layers." in n, skip=te_skip)

    pipe = ModularPipeline.from_pretrained(H3_DIR)
    pipe.load_components(names=["vae", "tokenizer", "processor", "scheduler"], pretrained_model_name_or_path=H3_DIR,
                         dtype=torch.bfloat16)
    pipe.update_components(transformer=dit, text_encoder=te)
    return pipe.to("cuda")


# ── 모델 전환 ────────────────────────────────────────────────────────────────────────────────────
def _ming_call(path: str, body: dict | None = None, timeout: float = 5.0) -> dict:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"http://127.0.0.1:{MING_PORT}{path}", data=data,
                                 headers={"content-type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            detail = json.loads(e.read() or b"{}").get("detail", str(e))
        except ValueError:
            detail = str(e)
        raise HTTPException(e.code, f"Ming: {detail}") from e


def _unit_name():
    # [WHY 2026-12-12] 사용자 «머신 관련은 로컬 파일로 빼서» — 유닛 이름(<units>-image)은 ~/.config/vibe-ai/machine.json 이 정한다 ⇒ 적어 두지 않고
    #   이 프로세스의 cgroup 에서 읽는다(예전 안내의 유닛 이름은 이미 옛 이름이었다).
    try:
        with open("/proc/self/cgroup") as f:
            name = f.read().strip().rsplit("/", 1)[-1]
        if name.endswith(".service"):
            return name[: -len(".service")]
    except OSError:
        pass
    return "<units>-image"


def _start_ming():
    # [WHY] 일꾼은 이 서버의 자식 = 같은 systemd 유닛 cgroup ⇒ 유닛을 재시작하면 같이 죽는다(고아가 메모리를 쥐지 않는다)
    p = subprocess.Popen([MING_PY, MING_WORKER], cwd=os.path.dirname(MING_WORKER))
    deadline = time.time() + 60
    while time.time() < deadline:
        if p.poll() is not None:
            raise RuntimeError(f"Ming 일꾼이 바로 죽었다(exit {p.returncode}) — journalctl --user -u {_unit_name()}")
        try:
            _ming_call("/health", timeout=2)
            return p
        except Exception:  # noqa: BLE001 — 아직 안 떴다
            time.sleep(1)
    p.kill()
    raise RuntimeError("Ming 일꾼이 60초 안에 응답하지 않았다")


def _start_comfy():
    """ComfyUI 를 이 서버의 자식으로 띄운다(127.0.0.1 만) — 가중치는 첫 편을 그릴 때 ComfyUI 가 올린다."""
    if not os.path.exists(COMFY_PY):
        raise RuntimeError(f"ComfyUI 가 없다({COMFY_PY}) — hosts/image/comfy-video-setup.sh 로 설치")
    code, _ = _http("GET", COMFY_URL + "/system_stats", timeout=2) if _port_open(COMFY_PORT) else (0, {})
    if code == 200:
        raise RuntimeError(f"{COMFY_PORT} 에 이미 다른 ComfyUI 가 떠 있다 — 그것을 끄고 다시(이 서버가 띄운 것만 내릴 수 있다)")
    # [WHY 2026-12-18] 위 TORCH_DISABLE_NATIVE_JIT 는 이 서버용이다 — ComfyUI 는 그것 없이 시험했다(Triton 이 Python.h 를 쓰므로 gpu1 에 python3.12-dev 를 깔았다).
    env = {k: v for k, v in os.environ.items() if k != "TORCH_DISABLE_NATIVE_JIT"}
    p = subprocess.Popen([COMFY_PY, "main.py", "--listen", "127.0.0.1", "--port", str(COMFY_PORT)], cwd=COMFY_DIR, env=env)
    deadline = time.time() + 120
    while time.time() < deadline:
        if p.poll() is not None:
            raise RuntimeError(f"ComfyUI 가 바로 죽었다(exit {p.returncode}) — journalctl --user -u {_unit_name()}")
        try:
            if _http("GET", COMFY_URL + "/system_stats", timeout=2)[0] == 200:
                return p
        except Exception:  # noqa: BLE001 — 아직 안 떴다
            pass
        time.sleep(1)
    p.kill()
    raise RuntimeError("ComfyUI 가 120초 안에 응답하지 않았다")


def _port_open(port: int) -> bool:
    import socket

    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _unload(model: str):
    """model 하나를 내린다(없으면 아무것도 안 한다). _lock 안에서만 부른다."""
    global _active
    p = _pipes.pop(model, None)
    if p is None:
        return
    if model in CHILD:
        p.terminate()
        try:
            p.wait(30)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
    del p
    _gb.pop(model, None)
    _last_used.pop(model, None)
    if _active == model:
        _active = None
    gc.collect()
    torch.cuda.empty_cache()
    print(f"unloaded {model} · 가용 {_mem_available_gb():.0f}GB", flush=True)


def _evict_until(need: float, keep: str) -> float:
    """가용이 need GB 가 될 때까지 keep 아닌 그림 모델을 오래 안 쓴 것부터 내린다. 마지막 가용을 돌려준다. _lock 안에서만."""
    avail = _mem_available_gb()
    for m in sorted((m for m in _pipes if m != keep), key=lambda m: _last_used.get(m, 0)):
        if avail >= need:
            break
        print(f"evict {m}: {keep} 에 가용 {need:.0f}GB 필요 · 지금 {avail:.0f}GB", flush=True)
        _unload(m)
        avail = _mem_available_gb()
    return avail


def _ensure(model: str):
    """model 을 메모리에 올린다 — 가용이 need_gb 이상이면 다른 모델은 둔 채로, 모자라면 다른 모델을 내려 가며. _lock 안에서만 부른다."""
    global _loading
    if model in _pipes:
        return _pipes[model]
    need = MODELS[model]["need_gb"]
    avail = _evict_until(need, model)
    if avail < need:
        raise HTTPException(503, f"메모리 부족: {MODELS[model]['label']} 은 가용 {need}GB 가 필요한데 지금 {avail:.0f}GB "
                                 "(배치 잡·다른 AI 모델이 쓰는 중) — 위 «AI 모델»에서 Qwen4·검사 모델을 내리거나 잠시 뒤 다시")
    _loading = model
    try:
        t0 = time.time()
        a0 = torch.cuda.memory_allocated()
        if model == "qwen":
            from diffusers import QwenImage21Pipeline

            p = QwenImage21Pipeline.from_pretrained(QWEN_DIR, dtype=torch.bfloat16).to("cuda")
        elif model == "h3":
            p = _load_h3()
        elif model == "video":
            p = _start_comfy()
        else:
            p = _start_ming()
        _pipes[model] = p
        _gb[model] = round((torch.cuda.memory_allocated() - a0) / 1024**3, 1)
        _last_used[model] = time.time()
        print(f"loaded {model} in {time.time() - t0:.1f}s · 올라간 것 {sorted(_pipes)} · 가용 {_mem_available_gb():.0f}GB", flush=True)
        return p
    except BaseException:
        p = None
        gc.collect()
        torch.cuda.empty_cache()
        raise
    finally:
        _loading = None


def _idle_reaper():
    while True:
        time.sleep(15)
        with _lock:
            if _busy:
                continue
            for m in [m for m in _pipes if time.time() - _last_used.get(m, 0) > IDLE_UNLOAD]:
                _unload(m)


class GenReq(BaseModel):
    prompt: str = Field(min_length=1, max_length=20000)
    model: str = Field(default="qwen", pattern="^(qwen|h3|ming|h3c)$")
    lora: str | None = Field(default=None, max_length=200)  # h3c 만 — ComfyUI models/loras/ 의 파일 이름
    lora_strength: float = Field(default=0.8, ge=0, le=2)
    width: int = 1024
    height: int = 1024
    seed: int | None = None
    images: list[str] = Field(default_factory=list)  # 편집용 참조 이미지(base64 PNG/JPEG/WebP, data: 접두어 허용)
    # [WHY 2026-12-09] 사용자 «원본도 webp 가 낫잖아 · 무손실 지원». webp = 무손실 WebP(픽셀 동일 · PNG 보다 작다), png = 옛 스튜디오 호환(기본).
    #   무손실 설정 = quality 50 · method 4: 1.6MP 합성 그림에서 PNG 2.71MB → 2.32MB · 0.59초. q100·m6 은 크기 같고 16.7초라 뺐다(실측).
    format: str = Field(default="png", pattern="^(png|webp)$")


def _decode(b64: str):
    from PIL import Image

    if b64.startswith("data:"):
        b64 = b64.split(",", 1)[1]
    return Image.open(io.BytesIO(base64.b64decode(b64))).convert("RGBA")


# ── gpu1 AI 모델 한눈에 · 켜고 끄기 ─────────────────────────────────────────────────────────────────
# [WHY 2026-12-09] 사용자 «어떤 AI 모델이 올라가 있는지 확인하고 켜고 끌 수 있게 — 메모리가 부족해 H3 를 못 올리는데 다른 모델을
#   내릴 수도 없네». 실측: 가용 45GB 중 Basalt Qwen4 27.5GB · Granite Guardian(ollama) 11.5GB 가 쥐고 있었다(H3 는 70GB 필요).
#   같은 박스의 세 서버(Basalt :8091 · ollama :11434 · 이 그림 서버)를 이 서버가 localhost 로 묻고 조작한다 — 스튜디오는 이미 이 서버에
#   닿는 길(터널 · 웹 = Access)이 있으므로 새 길을 열지 않는다. 메모리 = nvidia-smi 의 프로세스별 사용량(통합 메모리).
BASALT_URL = "http://127.0.0.1:8091"
OLLAMA_URL = "http://127.0.0.1:11434"
GUARD_MODEL = "granite4.1-guardian:8b-q8_0"  # bin/qwen-local 검사 훅(guard/guard.py)이 쓰는 모델


def _http(method: str, url: str, body: dict | None = None, timeout: float = 5.0) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={"content-type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read() or b"{}")
        except ValueError:
            return e.code, {}


def _gpu_gb_by_pid() -> dict[int, float]:
    try:
        out = subprocess.run(["nvidia-smi", "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=10).stdout
    except Exception:  # noqa: BLE001 — 없으면 크기만 못 보인다
        return {}
    m: dict[int, float] = {}
    for line in out.splitlines():
        try:
            pid, mb = (x.strip() for x in line.split(","))
            m[int(pid)] = m.get(int(pid), 0) + float(mb) / 1024
        except ValueError:
            continue
    return m


def _pids_matching(needle: str) -> list[int]:
    """명령줄에 needle 이 든 프로세스(/proc 직접 — pgrep -f 는 부른 셸 자신에 걸린다)."""
    out = []
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                with open(f"/proc/{d}/cmdline", "rb") as f:
                    if needle.encode() in f.read():
                        out.append(int(d))
            except OSError:
                continue
    return out


@app.get("/models/all")
def models_all():
    gpu = _gpu_gb_by_pid()
    gb = lambda pids: round(sum(gpu.get(p, 0) for p in pids), 1)  # noqa: E731
    rows = []
    # Basalt(Qwen4) — 채팅·로컬 에이전트·프롬프트 다듬기. 요청이 오면 스스로 올라간다(--lazy) · 5분 쉬면 스스로 내려간다.
    try:
        _, h = _http("GET", BASALT_URL + "/health", timeout=3)
        st = "loading" if h.get("loading") else "loaded" if h.get("loaded") else "unloaded"
    except Exception:  # noqa: BLE001
        st = "down"
    rows.append({"id": "basalt", "label": "Qwen4 35B (Basalt)", "use": "채팅 · 로컬 에이전트 · 프롬프트 다듬기 — 요청 오면 저절로 올라감",
                 "state": st, "gb": gb(_pids_matching("bin/basalt")) if st != "down" else 0})
    # Granite Guardian(ollama) — 로컬 에이전트 명령 검사. bin/qwen-local 이 띄운다(OLLAMA_KEEP_ALIVE 5분).
    try:
        _, ps = _http("GET", OLLAMA_URL + "/api/ps", timeout=3)
        loaded = {m["name"]: m for m in ps.get("models", [])}
        for name in sorted({GUARD_MODEL, *loaded}):
            m = loaded.get(name)
            rows.append({"id": f"ollama:{name}", "label": name.split(":")[0] + " (ollama)", "use": "로컬 에이전트 명령 검사 — 에이전트가 쓸 때 저절로 올라감",
                         "state": "loaded" if m else "unloaded", "gb": round((m or {}).get("size_vram", 0) / 1e9, 1)})
    except Exception:  # noqa: BLE001 — ollama 가 꺼져 있다(로컬 에이전트가 쓸 때 bin/qwen-local 이 띄운다)
        rows.append({"id": f"ollama:{GUARD_MODEL}", "label": GUARD_MODEL.split(":")[0] + " (ollama)", "use": "로컬 에이전트 명령 검사 — ollama 꺼짐(에이전트가 띄운다)",
                     "state": "down", "gb": 0})
    # 그림 모델 — 이 서버(Ming 은 자식 일꾼 = 따로 잰다) · 메모리가 되면 여럿이 같이 올라간다
    for k, v in MODELS.items():
        st = "loading" if _loading == k else "loaded" if k in _pipes else "unloaded"
        size = (gb([_pipes[k].pid]) if k in CHILD else _gb.get(k, 0)) if st == "loaded" else 0
        use = (f"영상(Video 탭) · H3-Image+LoRA(Image 탭) — ComfyUI 한 프로세스 · 가중치는 첫 장에 올라감 · 종류가 바뀌면 앞 것을 비움 · 가용 {v['need_gb']}GB 필요 · {IDLE_UNLOAD // 60}분 쉬면 저절로 내려감" if k == "video"
               else f"그림(가용 {v['need_gb']}GB 면 다른 그림 모델과 같이 · 모자라면 오래 안 쓴 것부터 내림)")
        rows.append({"id": f"image:{k}", "label": v["label"], "use": use,
                     "state": st, "gb": size, "need_gb": v["need_gb"]})
    with open("/proc/meminfo") as f:
        total = next(int(l.split()[1]) for l in f if l.startswith("MemTotal:")) / 1024 / 1024
    return {"mem_available_gb": round(_mem_available_gb(), 1), "mem_total_gb": round(total, 1), "image_busy": _busy, "models": rows}


class CtlReq(BaseModel):
    id: str = Field(pattern=r"^(basalt|ollama:[\w.:-]+|image:(qwen|h3|ming|video))$")
    action: str = Field(pattern="^(load|unload)$")


def _bg_load(model: str):
    # [WHY] 기다리지 않는다 — 누가 그리는 중이면 그 뒤에 줄 서 있다가 그 사람의 모델을 내려 버린다(그 사이 다음 장이 오면 더 나쁘다)
    if not _lock.acquire(timeout=1):
        print(f"load {model} skipped: 그리는 중", flush=True)
        return
    try:
        _ensure(model)
        _last_used[model] = time.time()  # 올린 뒤 IDLE_UNLOAD 동안은 둔다
    except Exception as e:  # noqa: BLE001 — 화면은 /models/all 로 상태를 본다
        print(f"load {model} failed: {e}", flush=True)
    finally:
        _lock.release()


@app.post("/models/control")
def models_control(req: CtlReq):
    if req.id == "basalt":
        code, j = _http("POST", BASALT_URL + ("/unload" if req.action == "unload" else "/load"), {},
                        timeout=10 if req.action == "unload" else 180)
        if code >= 400:
            raise HTTPException(409 if code == 409 else 502, f"Basalt {req.action} 실패({code}): {j}")
        return {"ok": True, "result": j}
    if req.id.startswith("ollama:"):
        name = req.id.split(":", 1)[1]
        code, j = _http("POST", OLLAMA_URL + "/api/generate",
                        {"model": name, "keep_alive": 0 if req.action == "unload" else "5m"}, timeout=120)
        if code >= 400:
            raise HTTPException(502, f"ollama {req.action} 실패({code}): {j.get('error', j)}")
        return {"ok": True}
    model = req.id.split(":", 1)[1]
    if req.action == "unload":
        if model not in _pipes:
            return {"ok": True, "result": "not loaded"}
        if not _lock.acquire(timeout=2):
            raise HTTPException(409, "그리는 중이거나 올리는 중이다 — 끝난 뒤에 내려라")
        try:
            _unload(model)
        finally:
            _lock.release()
        return {"ok": True}
    if _loading or _busy:
        raise HTTPException(409, "그리는 중이거나 다른 모델을 올리는 중이다")
    if model not in _pipes:
        need, avail = MODELS[model]["need_gb"], _mem_available_gb()
        # 다른 그림 모델을 내리면 돌아오는 만큼은 더해서 본다(_ensure 가 모자라면 내린다)
        gpu = _gpu_gb_by_pid()
        freed = sum(gpu.get(p.pid, 0) if m in CHILD else _gb.get(m, 0) for m, p in _pipes.items())
        if avail + freed < need:
            raise HTTPException(503, f"메모리 부족: {MODELS[model]['label']} 은 가용 {need}GB 가 필요한데 지금 {avail + freed:.0f}GB — 다른 모델을 먼저 내려라")
    threading.Thread(target=_bg_load, args=(model,), daemon=True).start()
    return {"ok": True, "started": True}


@app.get("/health")
def health():
    # loaded_models = 메모리에 있는 것 전부(오래 안 쓴 것 → 최근) · active = 마지막으로 그린 것(옛 화면 호환 — 없으면 가장 최근 것)
    lm = sorted(_pipes, key=lambda m: _last_used.get(m, 0))
    return {"ok": True, "loaded": bool(_pipes), "active": _active or (lm[-1] if lm else None), "loaded_models": lm,
            "loading": _loading is not None,
            "loading_model": _loading, "busy": _busy, "idle_unload": IDLE_UNLOAD,
            "models": {k: {"label": v["label"], "max_refs": v["max_refs"]} for k, v in MODELS.items()}}


def _gen_need_gb(w: int, h: int) -> float:
    """한 장을 그리는 동안 가중치 위에 더 드는 메모리(활성값) — 넓이에 비례.
    [WHY 2026-12-09] 올릴 때만 검사했더니 H3 DQHD(7.4MP) 한 장이 가중치 위에 ~10GB 를 더 써 gpu1 가용이 2GB 까지 내려갔다(실측 —
    그 순간 Basalt 가 20GB 로 같이 떠 있었다). 장마다 다시 본다: 3GB + 1.5GB/MP(DQHD ≈ 14GB · 1024² ≈ 4.6GB)."""
    return 3 + 1.5 * w * h / 1e6


def _image_workflow(req: GenReq, seed: int, refs: list[str]) -> dict:
    """공식 H3-Image T2I 템플릿(image_minimax_h3_image_t2i.json 의 하위 그래프)에서 프롬프트 다듬기(Qwen3.5)만 걷었다. refs = input/ 의 그림 이름."""
    model = ["unet", 0]
    wf: dict = {
        "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": IMAGE_FILES["dit"], "weight_dtype": "default"}},
        "clip": {"class_type": "CLIPLoader", "inputs": {"clip_name": VIDEO_FILES["te"], "type": "minimax", "device": "default"}},
        "vae": {"class_type": "VAELoader", "inputs": {"vae_name": IMAGE_FILES["vae"]}},
    }
    if req.lora:
        wf["lora"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": req.lora, "strength_model": req.lora_strength, "model": model}}
        model = ["lora", 0]
    cond = {"clip": ["clip", 0], "vae": ["vae", 0], "prompt": req.prompt, "width": req.width, "height": req.height}
    for i, name in enumerate(refs, 1):  # 프롬프트에서 <Picture i> · image_1 = 고칠 그림
        wf[f"ref{i}"] = {"class_type": "LoadImage", "inputs": {"image": name}}
        cond[f"images.image_{i}"] = [f"ref{i}", 0]
    wf.update({
        "cond": {"class_type": "MiniMaxH3ImageConditioning", "inputs": cond},
        "neg": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["cond", 0]}},
        "ks": {"class_type": "KSampler", "inputs": {"seed": seed, "steps": 6, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
                                                    "model": model, "positive": ["cond", 0], "negative": ["neg", 0], "latent_image": ["cond", 1]}},
        "dec": {"class_type": "VAEDecode", "inputs": {"samples": ["ks", 0], "vae": ["vae", 0]}},
        "save": {"class_type": "SaveImage", "inputs": {"images": ["dec", 0], "filename_prefix": f"vibe/img-{seed}"}},
    })
    return wf


def _run_h3c(req: GenReq, refs, seed: int):
    """h3c — ComfyUI 로 한 장(_lock 안). 활성값 어림은 다른 그림 모델과 같은 식."""
    from PIL import Image

    _comfy_prepare("image", _gen_need_gb(req.width, req.height), f"{req.width}×{req.height} 한 장")
    t1 = time.time()
    paths, names = [], []
    try:
        for i, im in enumerate(refs):
            buf = io.BytesIO()
            im.convert("RGB").save(buf, format="PNG")
            names.append(f"vibe-img-{int(t1 * 1000)}-{i}.png")
            paths.append(_comfy_input(names[-1], buf.getvalue()))
        data = _comfy_run(_image_workflow(req, seed, names))
    finally:
        for p in paths:
            if os.path.exists(p):
                os.remove(p)
        _last_used["video"] = time.time()  # ComfyUI 프로세스의 유휴 시계
    return Image.open(io.BytesIO(data)), t1


def _run(req: GenReq, refs, seed: int):
    global _active
    if req.model == "h3c":
        _active = "h3c"
        return _run_h3c(req, refs, seed)
    pipe = _ensure(req.model)
    _active = req.model
    # 활성값 자리가 모자라면 다른 그림 모델부터 내린다(지금 그릴 모델은 둔다)
    need = _gen_need_gb(req.width, req.height)
    avail = _evict_until(need, req.model)
    if avail < need:
        raise HTTPException(503, f"메모리 부족: {req.width}×{req.height} 한 장에 가용 {need:.0f}GB 가 더 필요한데 지금 {avail:.0f}GB "
                                 "(배치 잡·Basalt 가 쓰는 중) — 작은 크기로 하거나 잠시 뒤 다시")
    t1 = time.time()
    if req.model == "qwen":
        kw = dict(prompt=req.prompt, width=req.width, height=req.height, use_kv_cache=True,
                  generator=torch.Generator("cpu").manual_seed(seed))
        if refs:
            kw["image"] = refs[0] if len(refs) == 1 else refs
        return pipe(**kw).images[0], t1
    if req.model == "h3":
        kw = dict(prompt=req.prompt, width=req.width, height=req.height,
                  generator=torch.Generator().manual_seed(seed), output="images")
        if refs:
            refs = [r.convert("RGB") for r in refs]
            kw["image"] = refs[0] if len(refs) == 1 else refs
        return pipe(**kw)[0], t1
    from PIL import Image

    j = _ming_call("/generate", {"prompt": req.prompt, "width": req.width, "height": req.height, "seed": seed}, timeout=1800)
    # 일꾼은 첫 요청에 가중치를 올린다(실측 229초) — 그 시간을 «생성» 이 아니라 «로딩» 으로 센다
    return Image.open(io.BytesIO(base64.b64decode(j["png"]))), t1 + j.get("load_ms", 0) / 1000


@app.post("/generate")
def generate(req: GenReq):
    global _busy
    for side in (req.width, req.height):
        if not (256 <= side <= MAX_SIDE) or side % 16:
            raise HTTPException(400, f"가로·세로는 256~{MAX_SIDE} 사이의 16의 배수여야 한다: {req.width}x{req.height}")
    if req.width * req.height > MAX_AREA:
        raise HTTPException(400, f"넓이가 상한(5120×1440 = {MAX_AREA / 1e6:.1f}MP)을 넘는다: {req.width}x{req.height}")
    if not 0.25 <= req.width / req.height <= 4.0:
        raise HTTPException(400, "가로:세로는 1:4~4:1 사이여야 한다")
    info = H3C if req.model == "h3c" else MODELS[req.model]
    if req.model == "h3c":
        if not os.path.exists(os.path.join(COMFY_DIR, "models", "diffusion_models", IMAGE_FILES["dit"])):
            raise HTTPException(503, "H3-Image ComfyUI 파일이 없다 — hosts/image/comfy-video-setup.sh")
        if req.width % 32 or req.height % 32:
            raise HTTPException(400, f"H3-Image(ComfyUI)는 가로·세로가 32의 배수여야 한다: {req.width}x{req.height}")
        if req.lora and req.lora not in _video_loras():
            raise HTTPException(400, f"없는 LoRA: {req.lora}")
    elif req.lora:
        raise HTTPException(400, "LoRA 는 h3c(H3-Image ComfyUI)만 받는다")
    mx = info["max_refs"]
    if len(req.images) > mx:
        raise HTTPException(400, f"{info['label']} 은 참조 이미지를 받지 않는다" if mx == 0
                            else f"참조 이미지는 {mx}장까지")
    try:
        refs = [_decode(x) for x in req.images]
    except Exception as e:  # noqa: BLE001 — 사용자 입력 오류를 400 으로 돌려준다
        raise HTTPException(400, f"참조 이미지를 읽지 못했다: {e}") from e
    seed = req.seed if req.seed is not None else int(time.time() * 1000) % 2**31
    with _lock:
        _busy = True
        try:
            t0 = time.time()
            img, t1 = _run(req, refs, seed)
            buf = io.BytesIO()
            if req.format == "webp":
                img.save(buf, format="WEBP", lossless=True, quality=50, method=4)
            else:
                img.save(buf, format="PNG")
            t2 = time.time()
        except HTTPException:
            raise
        except Exception as e:  # noqa: BLE001
            # [WHY] 잡지 않으면 FastAPI 가 본문 없는 500 을 돌려 화면엔 «생성 실패 500» 만 남았다(실측: torchvision 누락) — 사유를 실어 보낸다.
            import traceback

            traceback.print_exc()
            raise HTTPException(500, f"{type(e).__name__}: {str(e).strip()[:600]}") from e
        finally:
            # [WHY 2026-12-09] 생성 중 잡은 활성값 메모리를 바로 돌려준다 — 안 하면 PyTorch 캐시가 쥐고 있어 1696×2528 한 장 뒤
            #   GPU 사용이 가중치 ~32GB 의 두 배(66.6GB)로 남았고, 같은 통합 메모리를 쓰는 Basalt 가 «RAM ran out» 으로 못 올라왔다(실측).
            gc.collect()
            torch.cuda.empty_cache()
            _busy = False
            _last_used[req.model] = time.time()
    data = base64.b64encode(buf.getvalue()).decode()
    return {
        # image + mime = 지금 규약 · png = 옛 스튜디오(format 을 안 보내는 판)가 읽는 키
        "image": data,
        "mime": f"image/{req.format}",
        **({"png": data} if req.format == "png" else {}),
        "model": req.model,
        "seed": seed,
        "width": img.width,
        "height": img.height,
        "load_ms": int((t1 - t0) * 1000),
        "gen_ms": int((t2 - t1) * 1000),
    }


# ── 영상(MiniMax-H3 FL2VA · ComfyUI) ──────────────────────────────────────────────────────────────
# [WHY 2026-12-18] 위 머리말 «video». 한 편에 수 분(864×480·2초 = 100초 실측) — 요청을 붙잡지 않고 잡 id 를 바로 돌려준다.
#   잡은 이 프로세스 메모리에만 있다(서버를 재시작하면 사라진다 · 끝난 mp4 는 스튜디오가 가져가 저장한 뒤 지운다).
#   그리기는 그림과 같은 _lock 하나로 줄 선다(GPU 하나 · 통합 메모리).
VIDEO_SHORT = {"480p": 480, "768p": 768}  # 짧은 변 — 768p = H3 기본
VIDEO_ASPECT = {"16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1.0, "4:3": 4 / 3, "3:4": 3 / 4, "21:9": 21 / 9}
_vjobs: dict[str, dict] = {}
_vseq = 0


class VideoReq(BaseModel):
    prompt: str = Field(min_length=1, max_length=20000)
    aspect: str = Field(default="16:9", pattern=r"^(16:9|9:16|1:1|4:3|3:4|21:9)$")
    quality: str = Field(default="480p", pattern="^(480p|768p)$")
    seconds: float = Field(default=5, ge=1, le=15)  # 학습 범위 ≈ 5~15초(124~362 프레임) — 짧으면 시험용
    steps: int = Field(default=20, ge=4, le=50)
    turbo: bool = False  # 8 단계 증류 LoRA(steps 무시)
    lora: str | None = Field(default=None, max_length=200)
    lora_strength: float = Field(default=0.8, ge=0, le=2)
    seed: int | None = None
    first_frame: str | None = None  # base64 그림(data: 접두어 허용) — 있으면 그 그림에서 시작하는 영상


def _video_size(aspect: str, quality: str) -> tuple[int, int]:
    s, r = VIDEO_SHORT[quality], VIDEO_ASPECT[aspect]
    long_ = max(s, round(s * max(r, 1 / r) / 32) * 32)
    return (long_, s) if r >= 1 else (s, long_)


def _video_frames(seconds: float) -> int:
    # 공식 템플릿 식 — 24fps 프레임 수를 모델 격자(17k+5)로 올린다
    n = max(5, round(seconds * 24))
    return n + (5 - n % 17) % 17


def _video_loras() -> list[str]:
    d = os.path.join(COMFY_DIR, "models", "loras")
    try:
        return sorted(f for f in os.listdir(d) if f.endswith(".safetensors") and f != VIDEO_FILES["turbo"])
    except OSError:
        return []


def _video_workflow(r: VideoReq, w: int, h: int, frames: int, seed: int, prefix: str, first: str | None) -> dict:
    """공식 T2V 템플릿(Comfy-Org/workflow_templates benchmarks/video_minimax_h3_t2v.json)의 노드를 그대로 — 스위치 노드만 걷었다."""
    model = ["unet", 0]
    wf: dict = {
        "unet": {"class_type": "UNETLoader", "inputs": {"unet_name": VIDEO_FILES["dit"], "weight_dtype": "default"}},
        "clip": {"class_type": "CLIPLoader", "inputs": {"clip_name": VIDEO_FILES["te"], "type": "minimax", "device": "default"}},
        "vvae": {"class_type": "VAELoader", "inputs": {"vae_name": VIDEO_FILES["vvae"]}},
        "avae": {"class_type": "VAELoader", "inputs": {"vae_name": VIDEO_FILES["avae"]}},
    }
    if r.turbo:
        wf["turbo"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": VIDEO_FILES["turbo"], "strength_model": 1, "model": model}}
        model = ["turbo", 0]
    if r.lora:
        wf["lora"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": r.lora, "strength_model": r.lora_strength, "model": model}}
        model = ["lora", 0]
    cond = {"prompt": r.prompt, "width": w, "height": h, "length": frames, "clip": ["clip", 0], "vae": ["vvae", 0]}
    if first:
        wf["first"] = {"class_type": "LoadImage", "inputs": {"image": first}}
        cond["first_frame"] = ["first", 0]
    wf.update({
        "cond": {"class_type": "MiniMaxH3ImageToVideo", "inputs": cond},
        "noise": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "sampler": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}},
        "sched": {"class_type": "BasicScheduler", "inputs": {"scheduler": "simple", "steps": 8 if r.turbo else r.steps, "denoise": 1, "model": model}},
        "guider": {"class_type": "BasicGuider", "inputs": {"model": model, "conditioning": ["cond", 0]}},
        "run": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["noise", 0], "guider": ["guider", 0], "sampler": ["sampler", 0],
                                                                  "sigmas": ["sched", 0], "latent_image": ["cond", 1]}},
        "vdec": {"class_type": "VAEDecode", "inputs": {"samples": ["run", 0], "vae": ["vvae", 0]}},
        "adec": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["run", 0], "vae": ["avae", 0]}},
        "mk": {"class_type": "CreateVideo", "inputs": {"fps": 24, "bit_depth": 8, "color_space": "sRGB", "codec": "none",
                                                       "images": ["vdec", 0], "audio": ["adec", 0]}},
        "save": {"class_type": "SaveVideo", "inputs": {"filename_prefix": prefix, "format": "auto", "format.codec": "auto", "codec": "auto",
                                                       "video": ["mk", 0]}},
    })
    return wf


# [WHY 2026-12-18] 사용자 «H3-Image + LoRA 를 Image 탭에» ⇒ 같은 ComfyUI 프로세스가 영상(FL2VA)과 그림(H3-Image)을 둘 다 그린다.
#   두 모델이 한 프로세스에 같이 남으면 가중치만 ~80GB 다(시험 때 ComfyUI 둘을 같이 띄웠더니 가용 7GB 까지 — 실측) ⇒
#   그리는 종류가 바뀔 때마다 ComfyUI 의 /free 로 앞 종류의 모델을 내리고 시작한다(같은 종류가 이어지면 둔다).
_comfy_kind: str | None = None  # ComfyUI 가 마지막으로 그린 종류 — "video" | "image"


def _comfy_prepare(kind: str, act_gb: float, what: str) -> None:
    """ComfyUI(자식 «video»)를 띄우고, 종류가 바뀌면 앞 모델을 비우고, 가중치 + 활성값 자리를 만든다. _lock 안에서만."""
    global _comfy_kind
    if "video" in _pipes and _pipes["video"].poll() is not None:  # 지난번에 죽은 ComfyUI — 자리만 치우고 다시 띄운다
        _pipes.pop("video")
        _comfy_kind = None
    _ensure("video")
    if _comfy_kind and _comfy_kind != kind:
        _http("POST", COMFY_URL + "/free", {"unload_models": True, "free_memory": True}, timeout=30)
        time.sleep(2)  # /free 는 다음 큐 틈에 비운다 — 바로 재면 아직 쥐고 있다
        print(f"comfy free: {_comfy_kind} → {kind} · 가용 {_mem_available_gb():.0f}GB", flush=True)
    p = _pipes["video"]
    # 가중치가 이미 올라가 있으면(같은 종류 · ComfyUI pid ≥ 20GB) 활성값만, 아니면 가중치 ~40GB 도
    resident = _comfy_kind == kind and _gpu_gb_by_pid().get(p.pid, 0) >= 20
    _comfy_kind = kind
    need = (0 if resident else 40) + act_gb
    avail = _evict_until(need, "video")
    if avail < need:
        raise HTTPException(503, f"메모리 부족: {what}에 가용 {need:.0f}GB 가 필요한데 지금 {avail:.0f}GB "
                                 "(배치 잡·Basalt 가 쓰는 중) — 작게 하거나 «AI 모델»에서 다른 모델을 내려라")


def _comfy_input(name: str, png: bytes) -> str:
    """ComfyUI input/ 에 그림을 둔다(LoadImage 가 읽는다) — 경로를 돌려준다(부른 쪽이 지운다)."""
    path = os.path.join(COMFY_DIR, "input", name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png)
    return path


def _comfy_run(wf: dict, cancelled=lambda: False, on_id=lambda pid: None) -> bytes:
    """워크플로를 넣고 끝날 때까지 기다려 첫 결과 파일(그림·영상)의 바이트를 돌려준다 — 파일은 지운다. 실패면 사유를 실어 던진다."""
    code, res = _http("POST", COMFY_URL + "/prompt", {"prompt": wf, "client_id": "vibe-ai"}, timeout=30)
    if code != 200 or "prompt_id" not in res:
        raise RuntimeError(f"ComfyUI 가 워크플로를 받지 않았다({code}): {json.dumps(res, ensure_ascii=False)[:600]}")
    pid = res["prompt_id"]
    on_id(pid)
    while True:
        time.sleep(1)
        _, hist = _http("GET", f"{COMFY_URL}/history/{pid}", timeout=10)
        item = hist.get(pid)
        if not item or not item.get("status", {}).get("completed") and item.get("status", {}).get("status_str") != "error":
            if _pipes.get("video") is None or _pipes["video"].poll() is not None:
                raise RuntimeError("ComfyUI 가 그리는 중에 죽었다 — 메모리 부족일 수 있다")
            continue
        st = item["status"]
        if st.get("status_str") == "error":
            msg = next((m[1] for m in st.get("messages", []) if m[0] == "execution_error"), {})
            if cancelled() or any(m[0] == "execution_interrupted" for m in st.get("messages", [])):
                raise RuntimeError("멈췄다")
            raise RuntimeError(f"{msg.get('node_type', '?')}: {str(msg.get('exception_message', '알 수 없는 오류')).strip()[:600]}")
        out = next((o for o in item.get("outputs", {}).values() if o.get("images")), None)
        if not out:
            raise RuntimeError("ComfyUI 가 결과 파일을 내지 않았다")
        f = out["images"][0]
        path = os.path.join(COMFY_DIR, "output", f.get("subfolder", ""), f["filename"])
        with open(path, "rb") as fh:
            data = fh.read()
        os.remove(path)  # 결과는 스튜디오 저장소에 남는다 — gpu1 에 쌓아 두지 않는다
        return data


def _video_job(jid: str, r: VideoReq, first_png: bytes | None):
    global _busy, _active
    j = _vjobs[jid]
    first_path = None
    with _lock:
        if j["state"] == "cancelled":
            return
        _busy, _active = True, "video"
        try:
            j["state"], t0 = "loading", time.time()
            w, h, frames = j["width"], j["height"], j["frames"]
            # 활성값 = 6GB + 0.12GB/(MP·프레임) — 864×480·56프레임 정점 38GB(가중치 포함 · 실측)를 넉넉히 덮는 어림
            _comfy_prepare("video", 6 + 0.12 * w * h / 1e6 * frames, f"{w}×{h}·{frames}프레임 영상")
            t1 = time.time()
            j.update(state="running", load_ms=int((t1 - t0) * 1000), run_at=t1)
            first = None
            if first_png:
                first = f"vibe-{jid}.png"
                first_path = _comfy_input(first, first_png)
            wf = _video_workflow(r, w, h, frames, j["seed"], f"vibe/{jid}", first)
            data = _comfy_run(wf, cancelled=lambda: j["state"] == "cancelled", on_id=lambda pid: j.update(comfy_id=pid))
            j.update(state="done", video=data, gen_ms=int((time.time() - t1) * 1000), done_at=time.time())
            print(f"video {jid} done {w}x{h}·{frames}f in {time.time() - t1:.0f}s · 가용 {_mem_available_gb():.0f}GB", flush=True)
        except HTTPException as e:
            j.update(state="error", error=str(e.detail), done_at=time.time())
        except Exception as e:  # noqa: BLE001 — 화면이 사유를 읽는다
            import traceback

            traceback.print_exc()
            j.update(state="cancelled" if j["state"] == "cancelled" else "error", error=f"{str(e).strip()[:800]}", done_at=time.time())
        finally:
            if first_path and os.path.exists(first_path):
                os.remove(first_path)
            _busy = False
            _last_used["video"] = time.time()


def _sweep_vjobs():
    # 끝난 지 1시간 지난 잡은 버린다(스튜디오가 가져가지 않은 mp4 가 메모리에 남지 않게)
    for k in [k for k, v in _vjobs.items() if v.get("done_at") and time.time() - v["done_at"] > 3600]:
        _vjobs.pop(k, None)


@app.get("/video/loras")
def video_loras():
    return {"loras": _video_loras(), "turbo": os.path.exists(os.path.join(COMFY_DIR, "models", "loras", VIDEO_FILES["turbo"])),
            "installed": os.path.exists(COMFY_PY)}


@app.post("/video/generate")
def video_generate(r: VideoReq):
    global _vseq
    if not os.path.exists(COMFY_PY):
        raise HTTPException(503, "ComfyUI 가 없다 — hosts/image/comfy-video-setup.sh 로 설치")
    if r.lora and r.lora not in _video_loras():
        raise HTTPException(400, f"없는 LoRA: {r.lora}")
    first_png = None
    if r.first_frame:
        try:
            buf = io.BytesIO()
            _decode(r.first_frame).convert("RGB").save(buf, format="PNG")
            first_png = buf.getvalue()
        except Exception as e:  # noqa: BLE001
            raise HTTPException(400, f"첫 프레임 그림을 읽지 못했다: {e}") from e
    _sweep_vjobs()
    _vseq += 1
    jid = f"{int(time.time())}-{_vseq}"
    w, h = _video_size(r.aspect, r.quality)
    seed = r.seed if r.seed is not None else int(time.time() * 1000) % 2**31
    _vjobs[jid] = {"state": "queued", "queued_at": time.time(), "width": w, "height": h, "frames": _video_frames(r.seconds), "seed": seed}
    threading.Thread(target=_video_job, args=(jid, r, first_png), daemon=True).start()
    return {"id": jid, **_vjob_view(jid)}


def _vjob_view(jid: str) -> dict:
    j = _vjobs[jid]
    return {k: j[k] for k in ("state", "width", "height", "frames", "seed", "error", "load_ms", "gen_ms", "queued_at", "run_at") if k in j}


@app.get("/video/jobs/{jid}")
def video_job(jid: str):
    if jid not in _vjobs:
        raise HTTPException(404, "그 잡이 없다(서버가 재시작됐거나 이미 가져갔다)")
    return _vjob_view(jid)


@app.get("/video/jobs/{jid}/file")
def video_file(jid: str):
    j = _vjobs.get(jid)
    if not j or j.get("state") != "done":
        raise HTTPException(404, "아직 영상이 없다")
    return Response(content=j["video"], media_type="video/mp4")


@app.delete("/video/jobs/{jid}")
def video_drop(jid: str):
    """가져간 뒤 지우기 · 기다리는 잡 빼기 · 그리는 잡 멈추기."""
    j = _vjobs.get(jid)
    if not j:
        return {"ok": True}
    if j["state"] in ("queued", "loading"):
        j["state"] = "cancelled"
        j["done_at"] = time.time()
    elif j["state"] == "running":
        j["state"] = "cancelled"
        _http("POST", COMFY_URL + "/interrupt", {}, timeout=5)
    else:
        _vjobs.pop(jid, None)
    return {"ok": True}


if __name__ == "__main__":
    # hosts/image-sync 가 이 pid 로 옛 서버를 내린다(pkill -f 는 ssh 명령줄 자신에 걸린다)
    with open(os.path.expanduser("~/qwen-image/server.pid"), "w") as f:
        f.write(str(os.getpid()))
    threading.Thread(target=_idle_reaper, daemon=True).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
