"""Receive PICOOC-L weigh-ins and deliver them to Tracker."""

import asyncio
import json
import logging
import os
import re
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from protocol import Reading, decode
from scan import scanner


log = logging.getLogger("picooc")
# Measured from the last final advertisement, not from the last stored weight.
BURST_GAP = 3.0
SOURCE = "picooc_mini_lite"


class Queue:
    def __init__(self, path: Path, boot_id: str):
        self.db = sqlite3.connect(path)
        self.boot_id = boot_id
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS pending (
                id TEXT PRIMARY KEY, body TEXT NOT NULL, rejected INTEGER
            );
            CREATE TABLE IF NOT EXISTS burst (
                address TEXT PRIMARY KEY, boot TEXT NOT NULL, seen REAL NOT NULL
            );
        """)
        self.last = dict(self.db.execute("SELECT address, seen FROM burst WHERE boot=?", (boot_id,)))
        self.saved = self.last.copy()

    def close(self):
        self.db.close()

    def observe(self, reading: Reading, monotonic: float, timestamp: str) -> str | None:
        address = reading.address
        if not reading.complete:
            if address in self.last:
                with self.db:
                    self.db.execute("DELETE FROM burst WHERE address=?", (address,))
                self.last.pop(address)
                self.saved.pop(address, None)
            return None

        previous = self.last.get(address)
        # Compare against a recent frame even when its weight differs. The
        # preceding live stage or a pause in the radio marks a new weighing.
        new_burst = previous is None or monotonic - previous > BURST_GAP
        measurement_id = None
        if new_burst or monotonic - self.saved[address] >= 1:
            with self.db:
                if new_burst:
                    measurement_id = str(uuid.uuid4())
                    body = json.dumps({
                        "id": measurement_id, "kilograms": reading.kilograms,
                        "measuredAt": timestamp, "source": SOURCE,
                    })
                    self.db.execute("INSERT INTO pending (id, body) VALUES (?, ?)", (measurement_id, body))
                self.db.execute("""
                    INSERT INTO burst VALUES (?, ?, ?)
                    ON CONFLICT(address) DO UPDATE SET boot=excluded.boot, seen=excluded.seen
                """, (address, self.boot_id, monotonic))
            self.saved[address] = monotonic
        self.last[address] = monotonic
        return measurement_id

    def next(self):
        return self.db.execute(
            "SELECT id, body FROM pending WHERE rejected IS NULL ORDER BY rowid LIMIT 1"
        ).fetchone()

    def finish(self, measurement_id: str, rejected: int | None = None):
        with self.db:
            if rejected is None:
                self.db.execute("DELETE FROM pending WHERE id=?", (measurement_id,))
            else:
                self.db.execute("UPDATE pending SET rejected=? WHERE id=?", (rejected, measurement_id))


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def post(url: str, token: str, measurement_id: str, body: str) -> int:
    request = urllib.request.Request(url, body.encode(), headers={
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
    })
    opener = urllib.request.build_opener(NoRedirect())
    try:
        with opener.open(request, timeout=10) as response:
            if response.status not in (200, 201):
                return response.status
            result = json.loads(response.read(4096))
            if not isinstance(result, dict) or result.get("id") != measurement_id:
                raise ValueError("unexpected API acknowledgement")
            return response.status
    except urllib.error.HTTPError as error:
        with error:
            return error.code


async def deliver(queue: Queue, endpoint: str, token: str, wake: asyncio.Event):
    delay = 1
    while True:
        wake.clear()
        pending = queue.next()
        if pending is None:
            await wake.wait()
            continue
        measurement_id, body = pending
        try:
            status = await asyncio.to_thread(post, endpoint, token, measurement_id, body)
        except (OSError, ValueError) as error:
            log.warning("Delivery will retry in %ss (%s)", delay, type(error).__name__)
        else:
            if status in (200, 201):
                queue.finish(measurement_id)
                log.info("Tracker confirmed %s (HTTP %s)", measurement_id, status)
                delay = 1
                continue
            if status in (400, 409, 422):
                queue.finish(measurement_id, status)
                log.error("Tracker rejected %s (HTTP %s). Record retained in the queue database.", measurement_id, status)
                delay = 1
                continue
            log.warning("Tracker returned HTTP %s. Delivery will retry in %ss", status, delay)
        await asyncio.sleep(delay)
        delay = min(delay * 2, 300)


async def discover(queue: Queue, address: str, adapter: str, wake: asyncio.Event):
    from bleak.exc import BleakError
    from dbus_fast import Message, MessageType
    from dbus_fast.aio import MessageBus
    from dbus_fast.constants import BusType

    bus = await MessageBus(bus_type=BusType.SYSTEM).connect()
    failure = asyncio.Event()
    scan_error = None

    def advertisement(device, advert):
        nonlocal scan_error
        if device.address.upper() != address or (advert.local_name or "").upper() != "PICOOC-L":
            return
        for company_id, payload in advert.manufacturer_data.items():
            reading = decode(company_id, payload)
            if reading is None or reading.address != address:
                continue
            now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
            try:
                measurement_id = queue.observe(reading, time.monotonic(), now)
            except sqlite3.Error as error:
                scan_error = error
                failure.set()
                return
            if measurement_id:
                wake.set()
                log.info("Queued weigh-in %s", measurement_id)

    try:
        async with scanner(advertisement, adapter, address):
            log.info("Bluetooth scan started on %s", adapter)
            while not failure.is_set():
                request = Message(destination="org.bluez", path=f"/org/bluez/{adapter}",
                                  interface="org.freedesktop.DBus.Properties", member="Get",
                                  signature="ss", body=["org.bluez.Adapter1", "Discovering"])
                reply = await asyncio.wait_for(bus.call(request), timeout=5)
                if reply is None or reply.message_type != MessageType.METHOD_RETURN or not reply.body[0].value:
                    raise BleakError("Bluetooth discovery stopped")
                try:
                    await asyncio.wait_for(failure.wait(), timeout=10)
                except asyncio.TimeoutError:
                    pass
            raise scan_error
    finally:
        bus.disconnect()


async def run():
    address = os.environ["PICOOC_ADDRESS"].upper()
    adapter = os.getenv("PICOOC_ADAPTER", "hci0")
    endpoint = os.environ["PICOOC_ENDPOINT"]
    token = (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "tracker-token").read_text().strip()
    url = urllib.parse.urlsplit(endpoint)
    if (url.scheme != "https" or not url.hostname or url.username is not None
            or url.password is not None or url.fragment or url.query):
        raise ValueError("PICOOC_ENDPOINT must be an HTTPS URL")
    if not re.fullmatch(r"(?:[0-9A-F]{2}:){5}[0-9A-F]{2}", address):
        raise ValueError("PICOOC_ADDRESS must be a Bluetooth address")
    if not re.fullmatch(r"hci[0-9]+", adapter) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        raise ValueError("Invalid Bluetooth adapter or Tracker credential")
    path = Path(os.environ["STATE_DIRECTORY"]) / "queue.sqlite3"
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    wake = asyncio.Event()
    with closing(Queue(path, boot_id)) as queue:
        # A scanner failure exits the process. systemd restarts it with the
        # same on-disk queue and last observed burst.
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(deliver(queue, endpoint, token, wake))
            tasks.create_task(discover(queue, address, adapter, wake))


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    asyncio.run(run())
