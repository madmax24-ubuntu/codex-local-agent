import json
import os
from pathlib import Path
import tempfile
import tomllib
import unittest
from unittest.mock import patch

from windows import portable as p


class PortableTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve() / "Portable Agent" / "codex-home"
        self.enterContext(patch.object(p, "HOME", self.home))
        self.enterContext(patch.dict(os.environ, {"HOME": temp.name, "USERPROFILE": temp.name,
                                               "CLA_LANGUAGE": "Russian", "CLA_CONFIGURE": "0",
                                               "LLAMA_UPSTREAM": "http://127.0.0.1:8080/v1"}, clear=True))
        self.enterContext(patch.object(p.install, "probe_models", return_value=[{"id": "llm"}]))
        self.props = self.enterContext(patch.object(p.install, "request_json", return_value={
            "model_path": "Qwen.gguf", "default_generation_settings": {"n_ctx": 262144},
            "modalities": {"vision": True}}))

    def test_profile(self):
        s = p.configure()
        self.assertEqual((s.profile, s.usable_context, s.auto_compact), ("qwen", 262000, 254140))
        self.assertEqual(s.reasoning_budgets["medium"], 2048)
        self.assertEqual(s.input_modalities, ["text", "image"])
        config = tomllib.loads((self.home / "config.toml").read_text(encoding="utf-8"))
        self.assertTrue(config["agents"]["enabled"])
        self.assertTrue(config["features"]["default_mode_request_user_input"])
        self.assertEqual(config["windows"]["sandbox"], "mxc")
        self.assertEqual(config["default_permissions"], ":workspace")
        self.assertIn("Russian", config["developer_instructions"])
        self.assertTrue((self.home / "AGENTS.md").exists())

    def test_relaunch_preserves_user_files(self):
        s = p.configure()
        for name in ("config.toml", "AGENTS.md"):
            (self.home / name).write_text("custom", encoding="utf-8")
        with patch.object(p, "discover", side_effect=AssertionError):
            self.assertEqual(s, p.configure())
        for name in ("config.toml", "AGENTS.md"):
            self.assertEqual((self.home / name).read_text(encoding="utf-8"), "custom")
        os.environ["CLA_CONFIGURE"] = "1"
        p.configure()
        self.assertTrue(list(self.home.glob("config.toml.backup-*")))
        self.assertEqual((self.home / "AGENTS.md").read_text(encoding="utf-8"), "custom")

    def test_cached_label(self):
        self.assertEqual(p.configure().display_name, "Qwen")
        path = self.home / "model_catalog.json"
        initial = json.loads(path.read_text(encoding="utf-8"))
        self.props.return_value = {"model_path": r"C:\Models\Muse-00001-of-00003.gguf"}
        self.assertEqual(p.configure().display_name, "Muse")
        initial["models"][0]["display_name"] = "Muse"
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), initial)
        self.props.side_effect = OSError()
        self.assertEqual(p.configure().display_name, "Local AI")
        self.props.side_effect = None
        self.props.return_value = {"model_path": "/opt/models/Next.gguf"}
        self.assertEqual(p.configure().display_name, "Next")

    def test_legacy_and_manual_label(self):
        os.environ["CLA_DISPLAY_NAME"] = "llm via llama.cpp"
        p.configure()
        del os.environ["CLA_DISPLAY_NAME"]
        self.assertEqual(p.configure().display_name, "Qwen")
        os.environ["CLA_DISPLAY_NAME"] = "Custom"
        self.assertEqual(p.configure().display_name, "Custom")
        del os.environ["CLA_DISPLAY_NAME"]
        self.assertEqual(p.configure().display_name, "Custom")

    def test_router_preserves_selection(self):
        p.configure()
        with patch.object(p.install, "probe_models", return_value=[{"id": "other"}, {"id": "llm"}]):
            self.props.reset_mock()
            self.assertEqual(p.configure().display_name, "Qwen")
            self.props.assert_not_called()

    def test_generic_and_key(self):
        self.props.side_effect = OSError()
        os.environ.update(CLA_CONTEXT="120064", LLAMA_API_KEY="fixture-value")
        s = p.configure()
        self.assertEqual((s.profile, s.usable_context, s.auto_compact), ("generic", 120000, 116400))
        self.assertEqual(s.input_modalities, ["text"])
        for name in ("env.cmd", "config.toml", "install-state.json"):
            self.assertNotIn("fixture-value", (self.home / name).read_text(encoding="utf-8"))

    def test_reject_unsafe_values(self):
        for url in ("http://user:pass@localhost", "http://localhost/?key=value", "http://localhost&cmd", "file:///tmp"):
            with self.assertRaises(ValueError):
                p.origin(url)
        with self.assertRaises(ValueError):
            p.safe('llm"\nexit')

    def test_integrity(self):
        with patch.object(p, "DATA", self.home):
            downloads = self.home / "downloads"
            downloads.mkdir(parents=True)
            (downloads / "editor.zip").write_bytes(b"corrupt")
            with patch.object(p.urllib.request, "urlopen", side_effect=ValueError("download needed")):
                with self.assertRaisesRegex(ValueError, "download needed"):
                    p.package("editor.zip")

    def test_own_profile_only(self):
        os.environ.update(CODEX_HOME="other", VSCODE_PORTABLE="other", CODEX_PROXY_PORT="8888",
                          PATH="tools", OPENAI_API_KEY="private")
        p.environment()
        self.assertEqual(os.environ["CODEX_HOME"], str(self.home))
        self.assertNotIn("CODEX_PROXY_PORT", os.environ)
        self.assertNotIn("OPENAI_API_KEY", os.environ)
        self.assertEqual(os.environ["VSCODE_PORTABLE"], str(p.VSCODE / "data"))
