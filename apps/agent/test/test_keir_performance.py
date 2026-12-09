import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

path = Path(__file__).resolve().parents[1] / "bin/keir-performance.py"
spec = importlib.util.spec_from_file_location("keir_performance", path)
metrics = importlib.util.module_from_spec(spec)
spec.loader.exec_module(metrics)


class PerformanceTest(unittest.TestCase):
    def test_partial_wake_and_repeated_usage_frames(self):
        with tempfile.TemporaryDirectory() as root:
            state = Path(root)
            source = state / "sessions/ticket-92/agy/wake-first/transcript.jsonl"
            source.parent.mkdir(parents=True)
            usage = dict(input_tokens=300, cache_read_tokens=900, output_tokens=100, thinking_tokens=30)
            step = {"event": "step_update", "step_update": {"state": "DONE", "step_index": 1,
                    "conversation_id": "id", "usage": usage}}
            def append(row):
                with source.open("a") as out:
                    print(json.dumps(row), file=out)
            append({"event": "init", "init": {"model": "gemini-4-neon"}})
            append(step)
            db = sqlite3.connect(":memory:")
            metrics.collect(db, state)
            append(step)
            append({"event": "result", "result": {"usage": usage}})
            metrics.collect(db, state)
            metrics.collect(db, state)
            self.assertEqual(db.execute("SELECT COUNT(*),input,cache_read,output,reasoning FROM meter").fetchone(),
                             (1, 300, 900, 100, 30))
            self.assertAlmostEqual(db.execute("SELECT usd FROM meter").fetchone()[0], .002535)

    def test_codex_repeated_rate_limit_frame_and_long_price(self):
        with tempfile.TemporaryDirectory() as root:
            source = Path(root) / "rollout.jsonl"
            usage = dict(input_tokens=300000, cached_input_tokens=200000, cache_write_input_tokens=0,
                         output_tokens=100, reasoning_output_tokens=20, total_tokens=300100)
            meter = {"timestamp": "2026-12-03T00:00:00Z", "payload": {"type": "token_count",
                     "info": {"last_token_usage": usage, "total_token_usage": usage}}}
            rows = [{"type": "turn_context", "payload": {"model": "gpt-6.2-sol"}}, meter, meter]
            source.write_text("\n".join(map(json.dumps, rows)))
            events = list(metrics.meter_events(source, "codex", 92, 0))
            self.assertEqual(len(events), 1)
            self.assertAlmostEqual(events[0][-1], .4415)

    def test_missing_price_and_feedback_timestamp(self):
        self.assertIsNone(metrics.equivalent("agy", "unknown", (1, 0, 0, 1, 0), "2026-12-04"))
        self.assertEqual(metrics.stamp(1730000000000), 1730000000)
