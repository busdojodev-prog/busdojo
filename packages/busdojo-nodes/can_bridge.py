"""BusDojo :: Node-RED と USB-CAN（gs_usb / candleLight）をつなぐ橋渡し

Node-RED の can-bus 設定ノードが 1 つ起動する。標準入出力で 1 行 1 JSON をやり取りする。

    python can_bridge.py --bitrate 500000 --channel 0

出力（stdout）:
    {"ev":"ready","bitrate":500000}
    {"ev":"rx","id":192,"ext":false,"rtr":false,"dlc":8,"data":[...],"ts":1765690000.123}
    {"ev":"sent","id":291}
    {"ev":"error","message":"..."}          バスを開けない・送れない（開けないときは終了コード 2）
入力（stdin）:
    {"op":"send","id":291,"ext":false,"data":[17,34]}
    {"op":"quit"}

- 自分が送ったフレームの送信完了通知（echo。is_rx=False）は出さない
- 標準入力が閉じたら（Node-RED が止まったら）、バスを閉じて終わる
- python-can の recv(timeout) は gs_usb で「無期限に待つ」になることがあるので _recv_internal を使う
"""
import argparse
import json
import os
import sys
import threading
import time

RECV_TIMEOUT_S = 0.1
_out_lock = threading.Lock()


def emit(obj):
    line = json.dumps(obj, separators=(",", ":"))
    with _out_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def setup_libusb():
    """Windows では libusb_package の DLL を pyusb に使わせる（tools/can_send.py と同じ）"""
    try:
        import ctypes

        import libusb_package
    except ImportError:
        return  # Linux などでは OS の libusb を使う
    dll = libusb_package.get_library_path()
    if not dll:
        return
    if hasattr(os, "add_dll_directory"):
        os.add_dll_directory(os.path.dirname(dll))
    ctypes.CDLL(dll)
    import usb.backend.libusb1
    import usb.core

    backend = usb.backend.libusb1.get_backend(find_library=lambda _: dll)
    orig = getattr(usb.core, "_busdojo_orig_find", None) or usb.core.find
    usb.core._busdojo_orig_find = orig

    def find(*a, **kw):
        kw.setdefault("backend", backend)
        return orig(*a, **kw)

    usb.core.find = find


def parent_alive(pid):
    """親（Node-RED）が生きているか。Windows は OpenProcess + GetExitCodeProcess で見る"""
    if pid <= 0:
        return True
    if os.name == "nt":
        import ctypes

        k32 = ctypes.windll.kernel32
        h = k32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        code = ctypes.c_ulong()
        ok = k32.GetExitCodeProcess(h, ctypes.byref(code))
        k32.CloseHandle(h)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def read_once(bus):
    fn = getattr(bus, "_recv_internal", None)
    if callable(fn):
        res = fn(timeout=RECV_TIMEOUT_S)
        if isinstance(res, tuple):
            return res[0]
        return res
    return bus.recv(timeout=RECV_TIMEOUT_S)


def release(bus):
    try:
        bus.shutdown()
    except Exception:  # noqa: BLE001
        pass
    try:
        import usb.util

        for name in ("gs_usb",):
            dev = getattr(bus, name, None)
            inner = getattr(dev, "gs_usb", None) if dev is not None else None
            for d in (dev, inner):
                if d is not None:
                    try:
                        usb.util.dispose_resources(d)
                    except Exception:  # noqa: BLE001
                        pass
    except Exception:  # noqa: BLE001
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bitrate", type=int, default=500000)
    ap.add_argument("--channel", type=int, default=0)
    ap.add_argument("--parent-pid", type=int, default=0)
    args = ap.parse_args()

    try:
        setup_libusb()
        import can

        bus = can.Bus(interface="gs_usb", channel=args.channel, index=args.channel, bitrate=args.bitrate)
    except Exception as e:  # noqa: BLE001
        emit({"ev": "error", "fatal": True, "message": f"USB-CAN を開けません: {type(e).__name__}: {e}"})
        return 2

    stop = threading.Event()

    def stdin_loop():
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except ValueError:
                emit({"ev": "error", "message": "JSON ではない入力"})
                continue
            op = req.get("op")
            if op == "quit":
                break
            if op == "send":
                try:
                    msg = can.Message(
                        arbitration_id=int(req["id"]),
                        is_extended_id=bool(req.get("ext", False)),
                        data=bytes(int(b) & 0xFF for b in req.get("data", [])),
                    )
                    bus.send(msg, timeout=0.5)
                    emit({"ev": "sent", "id": msg.arbitration_id})
                except Exception as e:  # noqa: BLE001
                    emit({"ev": "error", "message": f"送信できません: {type(e).__name__}: {e}"})
        stop.set()

    threading.Thread(target=stdin_loop, name="stdin", daemon=True).start()
    emit({"ev": "ready", "bitrate": args.bitrate, "channel": args.channel})

    code = 0
    last_check = 0.0
    while not stop.is_set():
        now = time.time()
        if now - last_check >= 1.0:
            last_check = now
            if not parent_alive(args.parent_pid):
                break  # 親が消えた。USB-CAN を手放して終わる
        try:
            msg = read_once(bus)
        except Exception as e:  # noqa: BLE001
            emit({"ev": "error", "fatal": True, "message": f"受信できません（抜けた？）: {type(e).__name__}: {e}"})
            code = 3
            break
        if msg is None or getattr(msg, "is_error_frame", False):
            continue
        if getattr(msg, "is_rx", True) is False:
            continue  # 自分が送ったフレームの echo
        emit({
            "ev": "rx",
            "id": msg.arbitration_id,
            "ext": bool(msg.is_extended_id),
            "rtr": bool(msg.is_remote_frame),
            "dlc": msg.dlc,
            "data": list(msg.data),
            "ts": msg.timestamp or time.time(),
        })

    release(bus)
    return code


if __name__ == "__main__":
    sys.exit(main())
