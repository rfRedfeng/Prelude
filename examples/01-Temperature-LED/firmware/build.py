"""Build the merged image from an activated ESP-IDF 5.5.6 environment."""
import hashlib
import os
from pathlib import Path
import subprocess
import sys


def main():
    here = Path(__file__).resolve().parent
    if not os.environ.get("IDF_PATH"):
        raise SystemExit("Activate ESP-IDF 5.5.6 before running this script.")
    os.chdir(here)
    os.environ["IDF_COMPONENT_MANAGER"] = "0"
    subprocess.run([
        "cmake", "-S", ".", "-B", "build", "-G", "Ninja",
        "-DIDF_TARGET=esp32c3", "-DSDKCONFIG=" + (here / "build/sdkconfig").as_posix(),
    ], check=True)
    subprocess.run(["cmake", "--build", "build", "--parallel", "4"], check=True)
    image = Path("build") / "temperature-led-c3.bin"
    subprocess.run([
        sys.executable, "-m", "esptool", "--chip", "esp32c3", "merge_bin",
        "-o", image.name, "@flash_args",
    ], cwd="build", check=True)
    print(hashlib.sha256(image.read_bytes()).hexdigest(), image)


if __name__ == "__main__":
    main()
