"""USB-CAN で一定時間だけ受信して、フレームを表示する（起動時送出の確認用）

    python tools/can_listen.py --seconds 8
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seconds", type=float, default=8.0)
    ap.add_argument("--bitrate", type=int, default=500000)
    ap.add_argument("--channel", type=int, default=0)
    args = ap.parse_args()

    bus = can.Bus(interface="gs_usb", channel=args.channel, bitrate=args.bitrate)
    deadline = time.time() + args.seconds
    count = 0
    print(f"listening {args.seconds}s ...", flush=True)
    while time.time() < deadline:
        msg = bus.recv(timeout=0.2)
        if msg is None:
            continue
        count += 1
        data = " ".join(f"{b:02x}" for b in msg.data)
        print(f"RX id=0x{msg.arbitration_id:03X} dlc={msg.dlc} {data}", flush=True)
    bus.shutdown()
    print(f"frames={count}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
