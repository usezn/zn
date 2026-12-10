"""Names of the programs a person types, as they run on this computer."""
import os


def npx_name() -> str:
    """`npx` everywhere: it is the word people type and the one the docs use, so hints print it on Windows too."""
    return "npx"


def zn_name() -> str:
    """`zn.cmd` on Windows (PowerShell refuses the zn.ps1 shim), `zn` elsewhere."""
    return "zn.cmd" if os.name == "nt" else "zn"


def zn_gate_name() -> str:
    """`zn-gate.cmd` on Windows: PowerShell with the default Restricted policy refuses the zn-gate.ps1 shim that
    npm install -g creates. `zn-gate` elsewhere."""
    return "zn-gate.cmd" if os.name == "nt" else "zn-gate"
