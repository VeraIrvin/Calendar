"""Capture raw BlueZ advertisements and check them against the Mini Lite format."""

import argparse
import asyncio
import json
import time
import sys
from datetime import datetime, timezone

from protocol import decode


def scanner(callback, adapter, pattern=None):
    from bleak import BleakScanner

    filters = {"DuplicateData": True}
    if pattern:
        filters["Pattern"] = pattern
    return BleakScanner(callback, adapter=adapter, bluez={"filters": filters})


async def capture(args):
    def report(device, advert):
        name = advert.local_name or ""
        if args.address:
            if device.address.upper() != args.address.upper():
                return
        elif not args.all and not name.upper().startswith("PICOOC"):
            return
        entries = []
        for company_id, payload in advert.manufacturer_data.items():
            reading = decode(company_id, payload)
            entries.append({
                "company_id": f"{company_id:#06x}",
                "payload": payload.hex(),
                "embedded_address": reading.address if reading else None,
                "kilograms": reading.kilograms if reading else None,
                "display_unit": reading.display_unit if reading else None,
                "complete": reading.complete if reading else None,
            })
        print(json.dumps({
            "received_at": datetime.now(timezone.utc).isoformat(timespec="milliseconds"),
            "monotonic": round(time.monotonic(), 3),
            "address": device.address,
            "local_name": name,
            "rssi": advert.rssi,
            "service_uuids": advert.service_uuids,
            "service_data": {key: value.hex() for key, value in advert.service_data.items()},
            "manufacturer_data": entries,
        }), flush=True)

    async with scanner(report, args.adapter, args.address):
        print("BLE scan started.", file=sys.stderr, flush=True)
        await asyncio.sleep(args.seconds)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adapter", default="hci0")
    parser.add_argument("--seconds", type=int, default=120)
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--address")
    target.add_argument("--all", action="store_true")
    asyncio.run(capture(parser.parse_args()))
