# PIO Projects

A VS Code extension for workspaces that hold many PlatformIO projects. It lists every project in one tree in the Explorer sidebar. Expand a project, right-click one of its envs, and build, flash or monitor it. You never need to switch PlatformIO's active env, and you never wait for it.

It is not affiliated with PlatformIO.

![alt text](images/screenshot.png)

## Before you start

You need the PlatformIO IDE or pioarduino IDE extension. PIO Projects uses them to build and flash; it does not replace them.

## Getting started

1. Install **PIO Projects** from the Extensions view (Ctrl+Shift+X).
2. Open a folder or workspace that holds one or more PlatformIO projects, that is folders with a `platformio.ini` file.
3. In the Explorer sidebar, open the **PIO Projects** panel. It lists every project.
4. Expand a project to see its envs. A `*` marks the default env.
5. Right-click an env and choose what to do, for instance **Build & Flash**. The output appears in a terminal.

## What you can do

Right-click an env:

| Action | What it does |
| --- | --- |
| Build | Compiles the env |
| Build & Flash | Compiles the env and writes it to the board |
| Build, Flash & Monitor | Same, then shows what the board prints on its serial port |
| Monitor | Shows what the board prints on its serial port |
| Monitor to Log File | Same, and also saves it to a file in the project's `logs/` folder |
| Flash Last Binary (ESP32) | Writes the env's last build to the board again without compiling, and keeps the board's stored settings. Appears only after a build with the pioarduino platform, see [Flash Last Binary in detail](#flash-last-binary-esp32-in-detail) |
| Clean | Deletes the env's build output |

Right-click a project for **Open in File Explorer** and **Open platformio.ini**.

When you switch to a file that belongs to a project, whichever editor shows it, the panel selects that project. A file outside every project, such as a shared library, leaves the selection as it was.

Running an action again replaces the earlier run. An action that needs the serial port first closes the monitors that PIO Projects opened, so you never have to close them yourself.

## Settings

| Setting | Default | Use |
| --- | --- | --- |
| `pioProjects.exclude` | `**/{.pio,.git,node_modules}/**` | Glob of `platformio.ini` files to leave out of the tree |
| `pioProjects.followActiveEditor` | `true` | Select the project of the file in the active tab |
| `pioProjects.pioPath` | empty | Path to `pio`. Empty: `~/.platformio/penv`, then `pio` on the PATH |

## Limits

- Envs defined in files that `extra_configs` pulls in are not listed.
- A monitor can miss what the board prints in the first second after a reset, especially on boards whose serial port is native USB and disappears during the reset.

## How it works

### The tree

Every folder of the workspace that holds a `platformio.ini` is a project. The tree is read straight from those files rather than from PlatformIO, so it appears at once and follows every edit. The `*` marks the env named in `default_envs`.

### Commands run for each action

Each action runs as a VS Code task in its own terminal.

| Action | What runs |
| --- | --- |
| Build | `pio run -e <env>` |
| Build & Flash | `pio run -e <env> -t upload` |
| Build, Flash & Monitor | `pio run -e <env> -t upload -t monitor` |
| Monitor | `pio device monitor -e <env>` |
| Monitor to Log File | `pio device monitor -e <env>` with the env's own `monitor_filters` plus `log2file`, which writes `logs/device-monitor-<date>-<time>.log` in the project |
| Flash Last Binary (ESP32) | `esptool write-flash` with parts of the env's last merged image in `.pio/build/<env>/`, as described below |
| Clean | `pio run -e <env> -t clean` |

### Flash Last Binary (ESP32) in detail

**Flash Last Binary (ESP32)** flashes the env's last build again without compiling anything, for instance on a board you swapped in. It needs no setup, and works with the [pioarduino](https://github.com/pioarduino/platform-espressif32) espressif32 platform, which writes `firmware.factory.bin` in `.pio/build/<env>/` with every build. That image holds the bootloader, the partition table and the app, with the flash mode, frequency and size in its header. Where a build has no such image, the action does not appear.

- The image is blank over the data partitions, so writing it whole would erase the board's stored settings (NVS, which Arduino's Preferences uses), its file system and its core dump. The extension therefore reads the partition table in the image and writes every part of the image except those data partitions, as PlatformIO's own upload does; it still writes otadata, so the board boots the new app. If the image holds no partition table, it flashes nothing and says so.
- The extension runs `esptool write-flash` with those parts, saved in `.pio/build/<env>/pio-projects-flash/`, and with the env's `upload_port` and `upload_speed` as `pio project config` resolves them. Without `upload_speed` it uses 460800 baud. Without `upload_port`, or with a pattern such as `COM*`, esptool tries each serial port and may pick the wrong board when several are connected.
- A clean deletes the build, so the action disappears until the next build.

PlatformIO's own `pio run -t nobuild -t upload` is not used: on pioarduino it omits the bootloader and partition table and gives the app no address ([pioarduino/platform-espressif32#359](https://github.com/pioarduino/platform-espressif32/issues/359)), and on any platform it deletes the build when the project changed since it was built.

## Development

### Try a change without installing it

1. In a terminal in this folder, run `npm install` (once, or after `package.json` changes).
2. In VS Code, press Ctrl+Shift+P, type **Debug: Select and Start Debugging**, press Enter and pick **Run PIO Projects extension**.
3. A second VS Code window opens with your working copy of the extension loaded. Open a folder with PlatformIO projects in it and test there.
4. After editing `extension.js`, close that window and press F5 in the first one to start it again.

Use step 2 rather than F5 the first time: in a workspace with several folders, F5 starts whichever debug configuration was chosen last, such as a firmware debug session.

### Install it in your everyday VS Code

1. In a terminal in this folder, run `npx vsce package`. It writes `pio-projects-<version>.vsix`.
2. Run `code --install-extension pio-projects-<version>.vsix --force`.
3. Reload VS Code (Ctrl+Shift+P, **Developer: Reload Window**).

### Publish a release

Push a tag such as `v0.1.0`. [The publish workflow](.github/workflows/publish.yml) then publishes the extension to the Visual Studio Marketplace and to Open VSX.

## License

[MIT](LICENSE)
