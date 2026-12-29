# PIO Projects

A VS Code extension for workspaces that hold many PlatformIO projects. It lists every project in one tree, in the Explorer sidebar. Expand a project to see its envs, then right-click an env to build, flash or monitor it. You never need to switch PlatformIO's active env, and you never wait for it.

It works alongside the PlatformIO IDE or pioarduino IDE extension, and needs PlatformIO Core installed. It is not affiliated with PlatformIO.

## The tree

- Every folder of the workspace that holds a `platformio.ini` is a project. The tree is read straight from those files, so it appears at once and follows every edit.
- A `*` marks the env named in `default_envs`.
- When you open a file, the tree selects the project it belongs to, so the tree also shows which project you are working on.
- Right-click a folder in the file tree and choose **Show in PIO Projects** to jump to its project.
- Right-click a project for **Open in File Explorer** and **Open platformio.ini**.

## Actions on an env

| Action | What runs |
| --- | --- |
| Build | `pio run -e <env>` |
| Build & Flash | `pio run -e <env> -t upload` |
| Build, Flash & Monitor | `pio run -e <env> -t upload -t monitor` |
| Monitor | `pio device monitor -e <env>` |
| Monitor to Log File | `pio device monitor -e <env>` with the env's own `monitor_filters` plus `log2file`, which writes `logs/device-monitor-<date>-<time>.log` in the project |
| Flash Last Binary | `esptool write-flash` with the binary saved in `bin/<env>/` (see below). Shown only when there is one |
| Clean | `pio run -e <env> -t clean` |

Each action runs as a VS Code task in its own terminal. Running an action again replaces the earlier run, and any action that needs the serial port first stops the monitors the extension started.

## Flash Last Binary (ESP32)

**Flash Last Binary** flashes a saved build without compiling anything: after a clean, from a fresh clone, or on a machine that has never built the project. It is available for the ESP32 family (`platform = espressif32`).

1. Copy [`scripts/save_binaries.py`](scripts/save_binaries.py) into your repository.
2. Add it to your envs, usually in the `[env]` section of `platformio.ini`:

   ```ini
   [env]
   extra_scripts = post:path/to/save_binaries.py
   ```

3. Build. Each build then saves its images to `bin/<env>/` with a `flash.json` that records the chip, offsets, flash mode and frequency, and the env's `upload_speed` and `upload_port`, as PlatformIO's own upload would use them.

Commit `bin/` if your team should flash binaries without building them. The setting `pioProjects.gitAddSavedBinaries` then stages a saved binary that git does not track yet each time you flash it.

## Settings

| Setting | Default | Use |
| --- | --- | --- |
| `pioProjects.exclude` | `**/{.pio,.git,node_modules}/**` | Glob of `platformio.ini` files to leave out of the tree |
| `pioProjects.followActiveEditor` | `true` | Select the project of the file in the active editor |
| `pioProjects.pioPath` | empty | Path to `pio`. Empty: `~/.platformio/penv`, then `pio` on the PATH |
| `pioProjects.gitAddSavedBinaries` | `false` | Stage untracked saved binaries before flashing them |

## Limits

- Envs defined in files that `extra_configs` pulls in are not listed.
- Output printed in the first second after a reset can be missed by a monitor, especially on boards whose serial port is native USB and disappears during the reset.

## Development

Run `npm install`, then press F5 in VS Code to start an Extension Development Host. `npx vsce package` builds a `.vsix` that `code --install-extension <file> --force` installs. Pushing a tag such as `v0.1.0` publishes the extension to the Visual Studio Marketplace and to Open VSX through [the publish workflow](.github/workflows/publish.yml).

## License

[MIT](LICENSE)
