"""Decode the PICOOC-L BLE Manufacturer Specific Data formats in docs/picooc.md."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Reading:
    address: str
    kilograms: float
    display_unit: int
    complete: bool


def decode(company_id: int, payload: bytes) -> Reading | None:
    if len(payload) not in (14, 17) or not 0 <= company_id <= 0xFFFF:
        return None
    frame = company_id.to_bytes(2, "little") + payload
    if sum(frame) & 0xFF != 0xFF:
        return None

    if len(frame) == 16 and frame[6:8] == b"\x39\x1f":
        offset = 8
        complete = True
    elif len(frame) == 19 and frame[6:8] == b"\x3e\x35" and frame[10] in (3, 4):
        offset = 11
        complete = frame[10] == 4
    else:
        return None

    kg = int.from_bytes(frame[offset:offset + 2], "big") / 20
    lb = (int.from_bytes(frame[offset + 4:offset + 6], "big") & 0x7FFF) / 10
    if complete and (not 2 <= kg <= 250 or abs(lb / 2.20462 - kg) > max(0.2, kg * 0.01)):
        return None
    address = ":".join(f"{byte:02X}" for byte in frame[:6])
    return Reading(address, kg, frame[offset + 6], complete)
