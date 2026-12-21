import asyncio
import json
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from protocol import decode
from service import Queue, deliver


TIMESTAMP = "2026-01-01T00:00:00.000+00:00"


def frame(data):
    raw = bytes.fromhex(data)
    return decode(int.from_bytes(raw[:2], "little"), raw[2:])


def replay():
    fixture = Path(__file__).with_name("fixtures") / "mini-lite-19.jsonl"
    return [(at / 1000, frame(data)) for at, data in map(json.loads, fixture.read_text().splitlines())]


class PicoocTest(unittest.TestCase):
    def test_receives_live_values_and_one_final_weight(self):
        rows = replay()
        self.assertTrue(all(reading.address == "02:00:00:00:00:01" for _, reading in rows))
        self.assertEqual({reading.kilograms for _, reading in rows if reading.complete}, {70.7})
        self.assertEqual({reading.kilograms for _, reading in rows if not reading.complete}, {0, 70.8, 71.3})

    def test_public_legacy_capture_and_invalid_data(self):
        # Source: the anonymized nRF Connect capture published in BLE Scale Sync.
        packet = "020000000001391f066813b0871000dc"
        self.assertEqual(frame(packet).kilograms, 82)
        self.assertIsNone(frame(packet[:-2] + "00"))
        self.assertIsNone(frame(packet[:-2]))
        self.assertIsNone(decode(-1, bytes(14)))

    def test_persistent_burst_and_identical_separate_weighings(self):
        rows = replay()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "queue.sqlite3"
            with closing(Queue(path, "boot")) as store:
                identifiers = [identifier for at, reading in rows
                               if (identifier := store.observe(reading, at, TIMESTAMP))]
                self.assertEqual(len(identifiers), 1)
            final_at, final = rows[-1]
            with closing(Queue(path, "boot")) as store:
                self.assertIsNone(store.observe(final, final_at + 0.1, TIMESTAMP))
                # A new live phase distinguishes back-to-back identical finals.
                self.assertIsNone(store.observe(rows[0][1], final_at + 1, TIMESTAMP))
                second_id = store.observe(final, final_at + 2, TIMESTAMP)
                self.assertNotEqual(second_id, identifiers[0])
                # The silent gap also works if all live packets were missed.
                third_id = store.observe(final, final_at + 15, TIMESTAMP)
                self.assertTrue(third_id)
            with closing(Queue(path, "next-boot")) as store:
                for identifier in [*identifiers, second_id, third_id]:
                    queued_id, body = store.next()
                    self.assertEqual(queued_id, identifier)
                    self.assertEqual(json.loads(body), {"id": identifier, "measuredAt": TIMESTAMP,
                                                       "kilograms": 70.7, "source": "picooc_mini_lite"})
                    store.finish(identifier)
                self.assertIsNone(store.next())
                self.assertIsNotNone(store.observe(final, 1, TIMESTAMP))


class DeliveryTest(unittest.IsolatedAsyncioTestCase):
    async def test_retries_network_api_and_auth_with_original_id_and_body(self):
        with tempfile.TemporaryDirectory() as folder, closing(Queue(Path(folder) / "db", "boot")) as store:
            store.observe(replay()[-1][1], 10, TIMESTAMP)
            expected = store.next()
            delivered = asyncio.Event()
            with patch("service.post", side_effect=[OSError(), 503, 401, 200]) as send, \
                    patch("service.asyncio.sleep", new_callable=unittest.mock.AsyncMock):
                finish = store.finish
                def notify(*args):
                    finish(*args)
                    delivered.set()
                with patch.object(store, "finish", side_effect=notify):
                    task = asyncio.create_task(deliver(store, "https://example.test/ingest", "token", asyncio.Event()))
                    try:
                        await asyncio.wait_for(delivered.wait(), timeout=3)
                    finally:
                        task.cancel()
                        with self.assertRaises(asyncio.CancelledError):
                            await task
                self.assertEqual(send.call_count, 4)
                self.assertTrue(all(call.args[2:] == expected for call in send.call_args_list))
                self.assertIsNone(store.next())
