# Maintaining PIO Projects

The extension is managed on the Visual Studio Marketplace under the publisher `aymlabs`, at <https://marketplace.visualstudio.com/manage/publishers/aymlabs>.

## Try a change without installing it

1. In a terminal in this folder, run `npm install` (once, or after `package.json` changes).
2. In VS Code, press Ctrl+Shift+P, type **Debug: Select and Start Debugging**, press Enter and pick **Run PIO Projects extension**.
3. A second VS Code window opens with your working copy of the extension loaded. Open a folder with PlatformIO projects in it and test there.
4. After editing `extension.js`, close that window and press F5 in the first one to start it again.

Use step 2 rather than F5 the first time: in a workspace with several folders, F5 starts whichever debug configuration was chosen last, such as a firmware debug session.

## Install it in your everyday VS Code

1. In a terminal in this folder, run `npx vsce package`. It writes `pio-projects-<version>.vsix`.
2. Run `code --install-extension pio-projects-<version>.vsix --force`.
3. Reload VS Code (Ctrl+Shift+P, **Developer: Reload Window**).

## Publish a release

Releases are published by hand to the Visual Studio Marketplace only.

1. Set the new version in `package.json` and `package-lock.json`, and add it to `CHANGELOG.md`.
2. Commit and push to `main`.
3. In a terminal in this folder, run `npx vsce package`. It writes `pio-projects-<version>.vsix`.
4. Open <https://marketplace.visualstudio.com/manage/publishers/aymlabs>, click the **...** next to **PIO Projects**, choose **Update** and upload the `.vsix` file.
5. Once the Marketplace has verified it, check the version on the extension's public page.

The repository also holds [an automatic publish workflow](.github/workflows/publish.yml), which is not used. GitHub would run it on every version tag, such as `v0.1.4`, to publish the extension to the Visual Studio Marketplace and to Open VSX. It cannot publish anything until the publishing tokens are stored as the repository secrets `VSCE_PAT` and `OVSX_PAT`.
