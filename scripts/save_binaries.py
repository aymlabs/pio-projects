# Saves the flashable images of every build to <project>/bin/<env>/, with a
# flash.json that tells the PIO Projects extension how to flash them, so that
# "Flash Last Binary" works after a clean, on a fresh clone, or on a machine
# that has never built the project. Commit bin/ if others should flash it.
#
# ESP32 family only (platform espressif32): the images and their offsets are
# the ones PlatformIO's own upload writes.
#
# Add it to each env, usually in the [env] section of platformio.ini:
#
#   extra_scripts = post:path/to/save_binaries.py
#
# The copy runs when the build process exits, whatever the outcome, so bin/
# also follows a build that was already up to date.

import atexit
import json
import os
import shutil

from SCons.Script import COMMAND_LINE_TARGETS

Import("env")  # noqa: F821

PLATFORM = env.PioPlatform().name  # noqa: F821


def _subst(expression):
    try:
        value = env.subst(expression)  # noqa: F821
    except Exception:
        return None
    return value if value and "$" not in value else None


def save():
    build_dir = env.subst("$BUILD_DIR")  # noqa: F821
    firmware = os.path.join(build_dir, env.subst("${PROGNAME}.bin"))  # noqa: F821
    if not os.path.isfile(firmware):
        return  # A clean, or a first build that failed.

    images = [(str(offset), env.subst(path)) for offset, path in env.get("FLASH_EXTRA_IMAGES", [])]  # noqa: F821
    if not images:
        return  # Not a full build, so the offsets are unknown.
    images.append((_subst("$ESP32_APP_OFFSET") or "0x10000", firmware))
    if not all(os.path.isfile(path) for _, path in images):
        print("save_binaries: an image is missing, bin/ left unchanged")
        return

    out_dir = os.path.join(env.subst("$PROJECT_DIR"), "bin", env.subst("$PIOENV"))  # noqa: F821
    os.makedirs(out_dir, exist_ok=True)
    manifest = {
        "tool": "esptool",
        "chip": env.BoardConfig().get("build.mcu", "auto"),  # noqa: F821
        "flashMode": _subst("${__get_board_flash_mode(__env__)}"),
        "flashFreq": _subst("${__get_board_f_image(__env__)}"),
        "baud": env.GetProjectOption("upload_speed", None),  # noqa: F821
        "port": env.GetProjectOption("upload_port", None),  # noqa: F821
        "images": [],
    }
    for offset, path in images:
        name = os.path.basename(path)
        shutil.copyfile(path, os.path.join(out_dir, name))
        manifest["images"].append({"offset": offset, "file": name})
    manifest = {k: v for k, v in manifest.items() if v is not None}
    with open(os.path.join(out_dir, "flash.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print("save_binaries: saved %s to %s" % (", ".join(i["file"] for i in manifest["images"]), out_dir))


if "nobuild" in COMMAND_LINE_TARGETS:
    pass  # An upload of an earlier build: its images are already saved.
elif PLATFORM == "espressif32":
    atexit.register(save)
else:
    print("save_binaries: platform %s is not supported, nothing saved" % PLATFORM)
