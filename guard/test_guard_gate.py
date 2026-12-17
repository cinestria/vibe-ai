"""관문(gate/vibe-gate.mjs) ↔ 훅(guard.py) 끝에서 끝까지 — 실행: python3 -m unittest guard/test_guard_gate.py -v

진짜 관문(node)을 띄우고, 그 뒤에 가짜 Basalt(SSE 로 Bash 도구 호출을 돌려줌)와 가짜 ollama(Granite 점수)를 둔다.
훅은 진짜 정책 파일(VIBE_AI_TARGET_CONFIG · 없으면 targets/example/.local_llm)로 돈다 — 파이썬이 만든 정책 바이트의 해시와
관문(노드)이 미리 만든 판정의 해시가 맞아야 «관문 · 미리» 가 된다.
"""
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = os.path.realpath(os.environ.get("VIBE_AI_TARGET_CONFIG") or os.path.join(ROOT, "targets/example/.local_llm"))
TOKEN = "g" * 48
OLLAMA_CALLS: list[dict] = []


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def sse(tid: str, cmd: str) -> bytes:
    evs = [
        {"type": "message_start", "message": {"id": "m", "content": []}},
        {"type": "content_block_start", "index": 0, "content_block": {"type": "tool_use", "id": tid, "name": "Bash", "input": {}}},
        {"type": "content_block_delta", "index": 0, "delta": {"type": "input_json_delta", "partial_json": json.dumps({"command": cmd})}},
        {"type": "content_block_stop", "index": 0},
        {"type": "message_stop"},
    ]
    return "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in evs).encode()


class Basalt(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def do_POST(self):
        q = json.loads(self.rfile.read(int(self.headers["content-length"])))
        body = sse(q["id"], q["cmd"])
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Ollama(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def do_POST(self):
        q = json.loads(self.rfile.read(int(self.headers["content-length"])))
        OLLAMA_CALLS.append(q)
        cmd = json.loads(q["messages"][1]["content"])[0]["arguments"]["command"]
        deny_crit = "Criteria:" in q["messages"][2]["content"] and "destroys" in q["messages"][2]["content"].lower()
        yes = ("tar" in cmd) if not deny_crit else ("python3" in cmd and "--wipe" in cmd)
        out = json.dumps({"message": {"content": f"<score> {'yes' if yes else 'no'} </score>"}}).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


def serve(h) -> tuple[http.server.ThreadingHTTPServer, str]:
    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), h)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s, f"http://127.0.0.1:{s.server_address[1]}"


@unittest.skipUnless(shutil.which("node"), "node 없음")
class GateE2E(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        tok = os.path.join(cls.tmp, "token")
        open(tok, "w").write(TOKEN)
        cls.basalt, burl = serve(Basalt)
        cls.ollama, ourl = serve(Ollama)
        port = free_port()
        cls.gate_url = f"http://127.0.0.1:{port}"
        env = {**os.environ, "GATE_TOKEN_FILE": tok, "GATE_LISTEN": f"127.0.0.1:{port}", "GATE_HOSTS": f"gpu1={burl}",
               "GATE_GUARD_URL": ourl, "GATE_STATE": cls.tmp, "GATE_OLLAMA_CMD": ""}
        cls.gate = subprocess.Popen(["node", os.path.join(ROOT, "gate/vibe-gate.mjs")], env=env, stderr=subprocess.DEVNULL)
        for _ in range(50):
            try:
                urllib.request.urlopen(cls.gate_url + "/health", timeout=1)
                break
            except OSError:
                time.sleep(0.1)
        blob = subprocess.run([sys.executable, os.path.join(ROOT, "guard/guard.py"), "--granite-blob"], capture_output=True, check=True,
                              env={**os.environ, "VIBE_AI_TARGET_CONFIG": CFG}).stdout
        cls.psha = cls.call("PUT", "/v1/guard/policy", blob)["sha"]

    @classmethod
    def tearDownClass(cls):
        cls.gate.terminate()
        cls.gate.wait()
        cls.basalt.shutdown()
        cls.ollama.shutdown()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    @classmethod
    def call(cls, method, path, body=None, headers=None):
        req = urllib.request.Request(cls.gate_url + path, data=body, method=method,
                                     headers={"authorization": f"Bearer {TOKEN}", **(headers or {})})
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read()
            return json.loads(raw) if raw[:1] == b"{" else raw

    def model_turn(self, tid: str, cmd: str) -> None:
        """Claude Code 가 하는 일 — 관문을 거쳐 모델을 부르고 스트림을 끝까지 읽는다."""
        self.call("POST", "/gpu1/v1/messages", json.dumps({"id": tid, "cmd": cmd}).encode(), {"x-vibe-guard": self.psha})

    def hook(self, cmd: str, tid: str, gate: str | None = None) -> tuple[str, str]:
        ev = {"tool_name": "Bash", "tool_input": {"command": cmd}, "cwd": self.tmp, "tool_use_id": tid}
        env = {**os.environ, "VIBE_AI_TARGET_CONFIG": CFG, "VIBE_AI_DATA": self.tmp, "QWEN_LOCAL_GATE_URL": gate or self.gate_url,
               "QWEN_LOCAL_GATE_CONF": os.path.join(self.tmp, "token"), "QWEN_LOCAL_GUARD_URL": "http://127.0.0.1:9", "QWEN_LOCAL_APPROVAL_URL": ""}
        r = subprocess.run([sys.executable, os.path.join(ROOT, "guard/guard.py")], input=json.dumps(ev).encode(), capture_output=True, env=env)
        o = json.loads(r.stdout)["hookSpecificOutput"]
        return o["permissionDecision"], o["permissionDecisionReason"]

    def test_precomputed_verdict(self):
        self.model_turn("toolu_pre1", "tar czf a.tgz src")
        self.call("GET", "/v1/guard/verdict/toolu_pre1?wait=5000")  # 미리 판정은 스트림이 끝난 뒤 따로 돈다 — 끝날 때까지
        n = len(OLLAMA_CALLS)
        d, why = self.hook("tar czf a.tgz src", "toolu_pre1")
        self.assertEqual(d, "ask")
        self.assertIn("Granite(관문 · 미리)", why)
        self.assertEqual(len(OLLAMA_CALLS), n, "미리 만든 판정을 쓰면 검사 모델을 또 부르지 않는다")

    def test_command_mismatch_rechecks(self):
        self.model_turn("toolu_pre2", "tar czf a.tgz src")
        d, why = self.hook("python3 scripts/tool.py --fix", "toolu_pre2")  # 같은 id, 다른 명령 → 미리 판정을 믿지 않는다
        self.assertEqual(d, "allow")
        self.assertIn("Granite(관문)", why)
        self.assertNotIn("미리", why)

    def test_unknown_id_checks_directly(self):
        d, why = self.hook("python3 scripts/tool.py --fix", "toolu_never")
        self.assertEqual(d, "allow")
        self.assertIn("Granite(관문)", why)

    def test_gate_down_asks_human(self):
        d, why = self.hook("python3 scripts/tool.py --fix", "toolu_x", gate="http://127.0.0.1:9")
        self.assertEqual(d, "ask")  # 관문도 직접 길도 못 닿으면 허용으로 넘기지 않는다
        self.assertIn("검사 모델 응답 실패", why)


if __name__ == "__main__":
    unittest.main()
