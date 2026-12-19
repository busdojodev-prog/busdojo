"""USB-CAN (candleLight / gs_usb) から 1 フレーム送る

使い方:
    python can_send.py --id 0x123 --data 11,22,33,44
    python can_send.py --id 291 --data 11,22 --count 3 --bitrate 500000

終了コード: 0=成功, 1=失敗（理由は stderr にも出る）
"""
import argparse
import ctypes
import os
import sys
import time

import libusb_package

DLL = libusb_package.get_library_path()
os.add_dll_directory(os.path.dirname(DLL))
ctypes.CDLL(DLL)

import usb.backend.libusb1  # noqa: E402
import usb.core  # noqa: E402

BACKEND = usb.backend.libusb1.get_backend(find_library=lambda _: DLL)
_orig_find = usb.core.find


def _find(*args, **kwargs):
    kwargs.setdefault("backend", BACKEND)
    return _orig_find(*args, **kwargs)


usb.core.find = _find

import can  # noqa: E402


def parse_data(text):
    if not text:
        return []
    out = []
    for part in text.replace(" ", ",").split(","):
        part = part.strip()
        if not part:
            continue
        out.append(int(part, 16))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", required=True, help="CAN ID (0x123 or 291)")
    ap.add_argument("--data", default="", help="hex bytes: 11,22,33")
    ap.add_argument("--count", type=int, default=1)
    ap.add_argument("--bitrate", type=int, default=500000)
    ap.add_argument("--channel", type=int, default=0)
    ap.add_argument("--interval-ms", type=int, default=50)
    args = ap.parse_args()

    can_id = int(args.id, 0)
    if not (0 <= can_id <= 0x7FF):
        print("id out of range (0..0x7FF)", file=sys.stderr)
        return 1
    if not (1 <= args.interval_ms <= 1000):
        print("interval-ms out of range (1..1000)", file=sys.stderr)
        return 1
    if not (1 <= args.count <= 100):
        print("count out of range (1..100)", file=sys.stderr)
        return 1
    data = parse_data(args.data)
    if len(data) > 8:
        print("data too long (max 8)", file=sys.stderr)
        return 1

    try:
        bus = can.Bus(interface="gs_usb", channel=args.channel, bitrate=args.bitrate)
    except Exception as e:
        print(f"open failed: {type(e).__name__}: {e}", file=sys.stderr)
        return 1

    try:
        for _ in range(max(1, args.count)):
            bus.send(can.Message(arbitration_id=can_id, data=data, is_extended_id=False))
            time.sleep(args.interval_ms / 1000.0)
    except Exception as e:
        print(f"send failed: {type(e).__name__}: {e}", file=sys.stderr)
        bus.shutdown()
        return 1

    bus.shutdown()
    print(f"sent id=0x{can_id:03X} dlc={len(data)} count={args.count}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
