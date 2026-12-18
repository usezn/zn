"""Shared helpers for the benchmark scripts: print the method and the machine they ran on.

Only generic facts are reported (CPU model, core count, OS family and release, Python
version, UTC time). No host name, user name, address or path is included.
"""

import datetime
import os
import platform
import sys


def _cpu_model():
    try:
        with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if line.lower().startswith("model name"):
                    return " ".join(line.split(":", 1)[1].split())
    except OSError:
        pass
    if sys.platform == "win32":
        try:
            import winreg

            key = winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            )
            return " ".join(str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).split())
        except OSError:
            pass
    return " ".join((platform.processor() or platform.machine() or "unknown").split())


def machine_info():
    return {
        "cpu_model": _cpu_model(),
        "cpu_cores": os.cpu_count() or 0,
        "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "python": platform.python_version(),
        "timestamp_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def print_method(lines):
    """Print the 'Method:' block."""
    print("Method:")
    for line in lines:
        print(f"  {line}")


def print_machine(info):
    """Print the 'Machine:' block."""
    print("Machine:")
    print(f"  CPU       : {info['cpu_model']}")
    print(f"  Cores     : {info['cpu_cores']}")
    print(f"  OS        : {info['os']}")
    print(f"  Python    : {info['python']}")
    print(f"  Timestamp : {info['timestamp_utc']}")
