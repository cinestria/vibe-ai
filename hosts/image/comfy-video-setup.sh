#!/usr/bin/env bash
# comfy-video-setup — gpu1 에 영상 모델(MiniMax-H3 FL2VA)과 H3-Image(+LoRA)를 돌릴 ComfyUI 를 깐다. gpu1 에서 돌린다(맥에서: ssh <gpu1> bash -s < 이 파일).
#
# [WHY 2026-12-18] 사용자 «H3 영상 판을 gpu1 에 · 고정 서비스로 띄우지 말고 AI 모델 리스트에 · Video 탭». ComfyUI 는 서비스로 두지 않는다 —
#   그림 서버(hosts/image/qwen-image-server.py)가 «AI 모델»에서 올릴 때 자식으로 띄우고, 내리거나 5분 쉬면 끈다. 이 파일은 설치만 한다.
#   torch = cu130 휠(aarch64 · GB10 sm_121 · 그림 서버 venv 와 같은 판) · Triton 이 첫 실행에 gcc 로 도우미를 빌드하며 Python.h 를 찾는다 ⇒
#   python3.12-dev 가 있어야 한다(없으면 텍스트 인코더 단계에서 CalledProcessError — 실측). 파일 = Comfy-Org/MiniMax-H3 의 ComfyUI 묶음
#   (공식 T2V 템플릿과 같은 고름: 가지친 int8_convrot DiT 21GB · nvfp4 텍스트 인코더 15.7GB · VAE 둘 · turbo 8-step LoRA) ≈ 42GB.
#   ⚖ MiniMax H3 Community License — 한국은 신청서가 필요하다고 적혀 있다(모델 카드).
#   덧붙일 LoRA 는 ~/ComfyUI/models/loras/ 에 .safetensors 로 넣으면 Video 탭 목록에 뜬다(.pt·.bin 은 열 때 코드가 돌 수 있어 받지 않는다).
set -euo pipefail
DIR="${COMFY_DIR:-$HOME/ComfyUI}"
HF="${HF_BIN:-$HOME/qwen-image-venv/bin/hf}"  # 그림 서버 venv 의 huggingface_hub CLI

if ! [ -f /usr/include/python3.12/Python.h ]; then
	echo "· python3.12-dev 가 없다 — sudo 로 깐다(Triton 이 Python.h 를 쓴다)"
	sudo apt-get update -q && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -q python3.12-dev
fi

[ -d "$DIR/.git" ] || git clone -q https://github.com/Comfy-Org/ComfyUI "$DIR"
cd "$DIR"
[ -x .venv/bin/python ] || python3 -m venv .venv
.venv/bin/pip install --progress-bar off -U pip
.venv/bin/pip install --progress-bar off torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu130
.venv/bin/pip install --progress-bar off -r requirements.txt
.venv/bin/python -c "import torch;print('torch',torch.__version__,torch.version.cuda,torch.cuda.is_available())"

cd "$DIR/models"
"$HF" download Comfy-Org/MiniMax-H3 \
	diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors \
	text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors \
	vae/minimax_h3_video_vae_int8_convrot.safetensors \
	vae/minimax_h3_audio_vae_fp32.safetensors \
	loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors \
	--local-dir .
# comfy.org 모델 쪽이 밝힌 DiT 해시
echo "e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a  diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors" | sha256sum -c
# [WHY 2026-12-18] 사용자 «H3-Image + LoRA 를 Image 탭에» — 같은 ComfyUI 가 H3-Image 도 그린다(Image 탭 «H3+LoRA» = 그림 서버 model h3c).
#   텍스트 인코더는 위 것을 같이 쓴다 · DiT 21GB + VAE 1.2GB
"$HF" download Comfy-Org/MiniMax-H3-Image \
	diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors \
	vae/minimax_h3_image_vae_fp16.safetensors \
	--local-dir .
echo "✔ ComfyUI + MiniMax-H3 FL2VA · H3-Image — 웹 앱 Machines 의 «MiniMax-H3 Video (ComfyUI)» 올리기 또는 Video 탭 첫 편이 띄운다"
