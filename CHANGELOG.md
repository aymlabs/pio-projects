# Changelog

## 0.1.4

The README shows a second screenshot, and is shorter.

## 0.1.3

Clicking a project's name selects and opens its folder in the Explorer file tree, and the arrow to its left shows its envs. Projects no longer have a right-click menu, so **Open in File Explorer** and **Open platformio.ini** are gone.

## 0.1.2

The README no longer holds the notes for developing and publishing the extension.

## 0.1.1

The README shows a screenshot of the panel, and no longer lists PlatformIO Core as a separate prerequisite, since the PlatformIO IDE and pioarduino IDE extensions install it.

## 0.1.0

First release: the PIO Projects tree, with Build, Build & Flash, Build, Flash & Monitor, Monitor, Monitor to Log File, Flash Last Binary (ESP32) and Clean on each env. Flash Last Binary (ESP32) flashes the env's last `firmware.factory.bin`, the merged image that the pioarduino espressif32 platform writes in `.pio/build/<env>/`, with esptool. It writes every part of that image except the data partitions other than otadata, so the board keeps its stored settings and file system.
