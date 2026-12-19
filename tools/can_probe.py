"""ACK の有無を調べるプローブ（机上専用）

**机上の閉じたバス（NUCLEO と USB-CAN だけ）で使うこと。実車のバスにつながない。**

gs_usb の `send()` は USB に積んだ時点で戻るので、送信成功＝ACK あり、にはならない。
ここでは送信後に **echo フレーム**（`is_rx=False` で返ってくる送信完了通知）を待ち、
返ってきたかどうかで ACK を判定する。

    python tools/can_probe.py                # 1 フレーム送って ACK を判定
    python tools/can_probe.py --count 3      # 最大 10

終了コード: 0=ack=yes / 1=ack=no / 2=unknown または partial（開けない・検証エラー・例外）
"""
import argparse
import ctypes
import os
import sys
import time

try:
    import libusb_package

    DLL = libusb_package.get_library_path()
    if not DLL:
        raise RuntimeError("libusb-1.0.dll not found")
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
except Exception as e:  # noqa: BLE001
    # 準備段階の失敗を ack=no(終了コード 1) と混同させない
    print(f"ack=unknown (setup failed: {type(e).__name__}: {e})")
    sys.exit(2)

MAX_COUNT = 10
ALLOWED_BITRATES = {125000, 250000, 500000, 1000000}


def parse_data(text):
    if not text:
        return []
    out = []
    for part in text.replace(" ", ",").split(","):
        if not part:
            continue
        v = int(part, 16)
        if not (0 <= v <= 0xFF):
            raise ValueError(f"byte out of range: {part}")
        out.append(v)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--id", default="0x321")
    ap.add_argument("--data", default="01,02")
    ap.add_argument("--count", type=int, default=1)
    ap.add_argument("--bitrate", type=int, default=500000)
    ap.add_argument("--timeout", type=float, default=0.5)
    args = ap.parse_args()

    try:
        can_id = int(args.id, 0)
        data = parse_data(args.data)
    except ValueError as e:
        print(f"ack=unknown (bad argument: {e})")
        return 2

    if args.bitrate not in ALLOWED_BITRATES:
        print(f"ack=unknown (bitrate must be one of {sorted(ALLOWED_BITRATES)})")
        return 2
    if not (0.05 <= args.timeout <= 2.0):
        print("ack=unknown (timeout must be 0.05..2.0)")
        return 2

    if not (0 <= can_id <= 0x7FF):
        print("id out of range (0..0x7FF)", file=sys.stderr)
        return 2
    if len(data) > 8:
        print("data too long (max 8)", file=sys.stderr)
        return 2
    if not (1 <= args.count <= MAX_COUNT):
        print(f"count out of range (1..{MAX_COUNT})", file=sys.stderr)
        return 2

    bus = None
    try:
        bus = can.Bus(interface="gs_usb", channel=0, bitrate=args.bitrate)
    except Exception as e:  # noqa: BLE001
        print(f"ack=unknown (open failed: {type(e).__name__}: {e})")
        return 2

    ack = "no"
    echoed = 0
    try:
        for _ in range(args.count):
            # 前のフレームの echo が残っていないように捨てる
            while bus.recv(0) is not None:
                pass
            msg = can.Message(arbitration_id=can_id, data=data, is_extended_id=False)
            try:
                bus.send(msg)
            except Exception as e:  # noqa: BLE001
                print(f"ack=unknown (send failed: {type(e).__name__}: {e})")
                return 2

            deadline = time.time() + args.timeout
            got = False
            while time.time() < deadline:
                m = bus.recv(max(0.001, deadline - time.time()))
                if m is None:
                    continue
                # 送信完了の echo（受信フレームではない）
                if (not getattr(m, "is_rx", True)) and m.arbitration_id == can_id:
                    got = True
                    break
            if got:
                echoed += 1
            time.sleep(0.05)

        ack = "yes" if echoed == args.count else ("no" if echoed == 0 else "partial")
    except Exception as e:  # noqa: BLE001
        print(f"ack=unknown (probe failed: {type(e).__name__}: {e})")
        return 2
    finally:
        if bus is not None:
            try:
                bus.shutdown()
            except Exception:  # noqa: BLE001
                pass

    print(f"ack={ack} echoed={echoed}/{args.count} id=0x{can_id:03X} dlc={len(data)}")
    if ack == "yes":
        return 0
    if ack == "no":
        return 1
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as e:  # noqa: BLE001
        print(f"ack=unknown (unexpected: {type(e).__name__}: {e})")
        sys.exit(2)
