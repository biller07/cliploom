"""App bundle entry point. Python runs in isolated mode."""
from pathlib import Path
import runpy
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here / "vendor"))
runpy.run_path(str(here / "bili.py"), run_name="__main__")
