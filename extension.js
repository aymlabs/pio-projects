// PIO Projects: every PlatformIO project of the workspace as a tree in the Explorer.
// Expand a project to see its envs; right-click an env to build, flash or monitor it.
// Envs are read straight from platformio.ini, so nothing waits on pio and PlatformIO's own
// active env is never changed. Actions run as VS Code tasks, one terminal per action.

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const TASK_TYPE = 'pioProjects';
const ACTIONS = {
  build: 'Build',
  upload: 'Build & Flash',
  uploadMonitor: 'Build, Flash & Monitor',
  monitor: 'Monitor',
  monitorLog: 'Monitor to Log File',
  flash: 'Flash Last Binary (ESP32)',
  clean: 'Clean',
};
const MONITORS = new Set(['monitor', 'monitorLog', 'uploadMonitor']);
const USES_PORT = new Set(['upload', 'flash', ...MONITORS]);
// Flash Last Binary (ESP32)'s baud rate when the env sets no upload_speed, as most ESP32 boards' manifests give.
const DEFAULT_ESP32_BAUD = 460800;

const config = () => vscode.workspace.getConfiguration('pioProjects');

// ---------- platformio.ini and last builds ----------

function parseIni(text) {
  const envs = [];
  let defaultEnvs = [];
  let section = null;
  let key = null;
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*[;#]/.test(raw) || raw.trim() === '') continue;
    const header = raw.match(/^\s*\[([^\]]+)\]/);
    if (header) {
      section = header[1].trim();
      key = null;
      if (section.startsWith('env:')) envs.push(section.slice(4).trim());
      continue;
    }
    if (section !== 'platformio') continue;
    const value = raw.replace(/\s+;.*$/, '');
    const kv = value.match(/^(\S[^=]*?)\s*=\s*(.*)$/);
    if (kv) {
      key = kv[1].trim();
      if (key === 'default_envs') defaultEnvs = splitList(kv[2]);
    } else if (/^\s/.test(value) && key === 'default_envs') {
      defaultEnvs.push(...splitList(value));
    }
  }
  return { envs, defaultEnvs };
}

function splitList(s) {
  return s.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
}

// The env's last build: the newest merged image, <PROGNAME>.factory.bin, that the pioarduino
// espressif32 platform writes in .pio/build/<env>/ with every build, or null when there is none.
// The image holds the bootloader, the partition table and the app, laid out from address 0x0;
// flashSegments decides which of its parts are written.
function lastBuild(dir, env) {
  const folder = path.join(dir, '.pio', 'build', env);
  try {
    let best = null;
    for (const name of fs.readdirSync(folder)) {
      if (!name.endsWith('.factory.bin')) continue;
      const file = path.join(folder, name);
      const time = fs.statSync(file).mtimeMs;
      if (!best || time > best.time) best = { folder, file, time };
    }
    return best;
  } catch {
    return null;
  }
}

// The parts of a merged image to write, as [{ offset, bytes }], leaving out every data
// partition except otadata: the merged image holds those areas blank (0xFF), so writing it
// whole would erase the board's NVS (Preferences) settings, file system and core dump.
// PlatformIO's own upload writes no data partition but otadata either.
// Throws when the image holds no partition table, rather than risk erasing data.
function flashSegments(image) {
  const parts = [];
  for (let base = 0; base + 32 <= image.length && parts.length === 0; base += 0x1000) {
    for (let at = base; at + 32 <= image.length && image[at] === 0xaa && image[at + 1] === 0x50; at += 32) {
      parts.push({ type: image[at + 2], subtype: image[at + 3], offset: image.readUInt32LE(at + 4), size: image.readUInt32LE(at + 8) });
    }
  }
  if (parts.length === 0) throw new Error('found no partition table in the image, so it cannot tell where the settings are');
  const DATA = 0x01, OTA = 0x00;
  const holes = parts.filter((p) => p.type === DATA && p.subtype !== OTA).sort((a, b) => a.offset - b.offset);
  const segments = [];
  let start = 0;
  for (const h of holes) {
    const end = Math.min(h.offset, image.length);
    if (end > start) segments.push({ offset: start, bytes: image.subarray(start, end) });
    start = Math.max(start, h.offset + h.size);
  }
  if (image.length > start) segments.push({ offset: start, bytes: image.subarray(start) });
  // Drop parts that are only padding, such as the gap before the bootloader.
  return segments.filter((s) => s.bytes.some((b) => b !== 0xff));
}

function age(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

// ---------- tree ----------

class ProjectTree {
  constructor() {
    this.projects = [];
    this._emitter = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._emitter.event;
  }

  async refresh() {
    const exclude = config().get('exclude') || undefined;
    const uris = await vscode.workspace.findFiles('**/platformio.ini', exclude);
    const multiRoot = (vscode.workspace.workspaceFolders || []).length > 1;
    const projects = [];
    for (const uri of uris) {
      let text;
      try {
        text = fs.readFileSync(uri.fsPath, 'utf8');
      } catch {
        continue;
      }
      const dir = path.dirname(uri.fsPath);
      const rel = vscode.workspace.asRelativePath(dir, multiRoot);
      const { envs, defaultEnvs } = parseIni(text);
      const project = { kind: 'project', dir, name: path.basename(dir), sortKey: rel.replace(/\\/g, '/') };
      project.envNodes = envs.map((env) => {
        const build = lastBuild(dir, env);
        return { kind: 'env', project, env, isDefault: defaultEnvs.includes(env), binTime: build ? build.time : null };
      });
      projects.push(project);
    }
    projects.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
    this.projects = projects;
    this._emitter.fire();
  }

  projectFor(fsPath) {
    const target = path.resolve(fsPath).toLowerCase();
    let best = null;
    for (const p of this.projects) {
      const dir = path.resolve(p.dir).toLowerCase();
      if ((target === dir || target.startsWith(dir + path.sep)) && (!best || dir.length > best.dir.length)) best = p;
    }
    return best;
  }

  getChildren(node) {
    if (!node) return this.projects;
    return node.kind === 'project' ? node.envNodes : [];
  }

  getParent(node) {
    return node.kind === 'env' ? node.project : undefined;
  }

  getTreeItem(node) {
    const C = vscode.TreeItemCollapsibleState;
    if (node.kind === 'project') {
      const item = new vscode.TreeItem(node.name, node.envNodes.length ? C.Collapsed : C.None);
      item.id = node.dir;
      item.tooltip = node.dir;
      item.contextValue = 'pioProject';
      // A click on the name reveals the folder; with a command, VS Code expands the envs only
      // from the arrow. Selecting the project from Follow Active Editor runs no command.
      item.command = { command: 'pioProjects.revealInExplorer', title: 'Reveal in Explorer View', arguments: [node] };
      return item;
    }
    const item = new vscode.TreeItem(node.env, C.None);
    item.id = node.project.dir + '|' + node.env;
    item.description = node.isDefault ? '*' : '';
    item.tooltip = node.binTime !== null ? `Last binary built ${age(node.binTime)}` : undefined;
    // "pioEnvBin" adds Flash Last Binary (ESP32) to the right-click menu.
    item.contextValue = node.binTime !== null ? 'pioEnvBin' : 'pioEnv';
    return item;
  }
}

// ---------- tools ----------

function penvBin(name) {
  const home = os.homedir();
  return process.platform === 'win32'
    ? path.join(home, '.platformio', 'penv', 'Scripts', name + '.exe')
    : path.join(home, '.platformio', 'penv', 'bin', name);
}

function pioPath() {
  const configured = config().get('pioPath');
  if (configured) return configured;
  return fs.existsSync(penvBin('pio')) ? penvBin('pio') : 'pio';
}

// esptool as [command, leading args]: the one in PlatformIO's Python environment, then the
// one in PlatformIO's tool-esptoolpy package, then esptool on the PATH.
function esptoolCommand() {
  if (fs.existsSync(penvBin('esptool'))) return [penvBin('esptool'), []];
  const script = path.join(os.homedir(), '.platformio', 'packages', 'tool-esptoolpy', 'esptool.py');
  if (fs.existsSync(script) && fs.existsSync(penvBin('python'))) return [penvBin('python'), [script]];
  return ['esptool', []];
}

// esptool 5 spells its commands with hyphens; earlier versions with underscores.
let esptoolMajor;
function esptoolVersion() {
  if (esptoolMajor !== undefined) return Promise.resolve(esptoolMajor);
  const [cmd, lead] = esptoolCommand();
  return new Promise((resolve) => {
    execFile(cmd, [...lead, 'version'], (err, stdout) => {
      const m = String(stdout || '').match(/v?(\d+)\.\d+/);
      esptoolMajor = m ? Number(m[1]) : 5;
      resolve(esptoolMajor);
    });
  });
}

// The env's options as pio resolves them (inheritance and ${...} included), as a Map, or null
// when pio cannot read the project.
function envOptions(dir, env) {
  return new Promise((resolve) => {
    execFile(pioPath(), ['project', 'config', '-d', dir, '--json-output'], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const section = JSON.parse(stdout).find(([name]) => name === 'env:' + env);
        resolve(new Map(section ? section[1] : []));
      } catch {
        resolve(null);
      }
    });
  });
}

// The env's own monitor_filters, since filters given on the command line replace them.
async function monitorFilters(dir, env) {
  const options = await envOptions(dir, env);
  if (!options) return null;
  const value = options.get('monitor_filters') || [];
  return Array.isArray(value) ? value : splitList(String(value));
}

// ---------- running ----------

// [command, args, cwd] for an action.
async function commandFor(dir, env, action) {
  const base = ['-d', dir, '-e', env];
  switch (action) {
    case 'build':
      return [pioPath(), ['run', ...base], dir];
    case 'upload':
      return [pioPath(), ['run', ...base, '-t', 'upload'], dir];
    case 'uploadMonitor':
      return [pioPath(), ['run', ...base, '-t', 'upload', '-t', 'monitor'], dir];
    case 'monitor':
      return [pioPath(), ['device', 'monitor', ...base], dir];
    case 'monitorLog': {
      let filters = await monitorFilters(dir, env);
      if (filters === null) {
        vscode.window.showWarningMessage(`PIO Projects: could not read the monitor filters of ${env}; logging without them.`);
        filters = [];
      }
      const all = [...new Set([...filters, 'log2file'])];
      return [pioPath(), ['device', 'monitor', ...base, ...all.flatMap((f) => ['-f', f])], dir];
    }
    case 'flash': {
      // The image's header already holds the flash mode, frequency and size, which esptool keeps.
      // A port pattern such as COM* is left out: esptool then finds the board itself.
      const build = lastBuild(dir, env);
      const options = (await envOptions(dir, env)) || new Map();
      const port = options.get('upload_port');
      const [cmd, lead] = esptoolCommand();
      const write = (await esptoolVersion()) >= 5 ? 'write-flash' : 'write_flash';
      const args = [...lead];
      if (port && !/[*?[]/.test(String(port))) args.push('-p', String(port));
      args.push('-b', String(options.get('upload_speed') || DEFAULT_ESP32_BAUD), write);
      // Each part goes to its own file, which esptool writes at the part's address.
      const out = path.join(build.folder, 'pio-projects-flash');
      fs.rmSync(out, { recursive: true, force: true });
      fs.mkdirSync(out);
      for (const s of flashSegments(fs.readFileSync(build.file))) {
        const hex = '0x' + s.offset.toString(16);
        const file = path.join(out, `${hex}.bin`);
        fs.writeFileSync(file, s.bytes);
        args.push(hex, file);
      }
      return [cmd, args, build.folder];
    }
    case 'clean':
      return [pioPath(), ['run', ...base, '-t', 'clean'], dir];
  }
  throw new Error('Unknown action ' + action);
}

async function stopExecutions(predicate) {
  const running = vscode.tasks.taskExecutions.filter((x) => x.task.definition.type === TASK_TYPE && predicate(x.task.definition));
  if (running.length === 0) return;
  const ended = new Promise((resolve) => {
    let left = running.length;
    const sub = vscode.tasks.onDidEndTask((e) => {
      if (running.includes(e.execution) && --left === 0) {
        sub.dispose();
        resolve();
      }
    });
    setTimeout(() => {
      sub.dispose();
      resolve();
    }, 3000);
  });
  running.forEach((x) => x.terminate());
  await ended;
}

async function runAction(node, action) {
  if (!node || node.kind !== 'env') {
    return vscode.window.showWarningMessage('PIO Projects: right-click an env in the PIO Projects view.');
  }
  const { project, env } = node;
  // Re-running an action replaces it, and anything that needs the serial port
  // first stops every monitor this extension started, so the port is free.
  await stopExecutions((d) => (d.dir === project.dir && d.env === env && d.action === action) || (USES_PORT.has(action) && MONITORS.has(d.action)));

  if (action === 'flash') {
    const build = lastBuild(project.dir, env);
    if (!build) return vscode.window.showWarningMessage(`PIO Projects: ${project.name} has no build of ${env} with a .factory.bin image.`);
    vscode.window.setStatusBarMessage(`PIO Projects: flashing ${project.name} (${env}), built ${age(build.time)}`, 8000);
  }

  let command, args, cwd;
  try {
    [command, args, cwd] = await commandFor(project.dir, env, action);
  } catch (e) {
    return vscode.window.showErrorMessage(`PIO Projects: ${ACTIONS[action]} of ${project.name} (${env}) stopped: ${e.message}.`);
  }
  const task = new vscode.Task(
    { type: TASK_TYPE, dir: project.dir, env, action },
    vscode.TaskScope.Workspace,
    `${ACTIONS[action]} ${project.name} (${env})`,
    'PIO Projects',
    new vscode.ProcessExecution(command, args, { cwd }),
    []
  );
  task.presentationOptions = {
    reveal: vscode.TaskRevealKind.Always,
    panel: vscode.TaskPanelKind.Dedicated,
    clear: true,
    focus: MONITORS.has(action),
  };
  await vscode.tasks.executeTask(task);
  if (action === 'monitorLog') vscode.window.setStatusBarMessage(`PIO Projects: logging to ${path.join(project.dir, 'logs')}`, 8000);
}

// ---------- activation ----------

// The file in the active tab, whichever editor shows it, or undefined for a tab without one,
// such as a Markdown preview or the settings.
function activeFile() {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
  const input = tab && tab.input;
  const uri = input && (input.uri || input.modified);
  return uri instanceof vscode.Uri && uri.scheme === 'file' ? uri : undefined;
}

function activate(context) {
  const tree = new ProjectTree();
  const view = vscode.window.createTreeView('pioProjects', { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(view);

  let timer;
  const refreshSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => tree.refresh(), 300);
  };
  const watchers = ['**/platformio.ini', '**/.pio/build/*/*.factory.bin'].map((g) => vscode.workspace.createFileSystemWatcher(g));
  for (const w of watchers) {
    w.onDidChange(refreshSoon);
    w.onDidCreate(refreshSoon);
    w.onDidDelete(refreshSoon);
  }
  context.subscriptions.push(
    ...watchers,
    vscode.workspace.onDidChangeWorkspaceFolders(refreshSoon),
    // A watcher misses .pio when files.watcherExclude covers it: the end of this extension's own
    // tasks refreshes the tree too.
    vscode.tasks.onDidEndTask((e) => e.execution.task.definition.type === TASK_TYPE && refreshSoon()),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('pioProjects.exclude') && refreshSoon())
  );

  // Select the project of the file in the active tab. Tabs rather than text editors, so a file
  // shown in another editor, such as a Markdown viewer, counts too. A file opened while the panel
  // is hidden, or before the tree is read, is followed once the panel shows or the tree is read.
  let followed;
  const follow = () => {
    if (!view.visible || !config().get('followActiveEditor')) return;
    const uri = activeFile();
    if (!uri || uri.toString() === followed) return;
    const project = tree.projectFor(uri.fsPath);
    if (!project) return;
    followed = uri.toString();
    view.reveal(project, { select: true, focus: false, expand: false }).then(undefined, () => {});
  };

  for (const action of Object.keys(ACTIONS)) {
    context.subscriptions.push(vscode.commands.registerCommand('pioProjects.' + action, (node) => runAction(node, action)));
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('pioProjects.refresh', () => tree.refresh()),
    // Revealing the project's platformio.ini opens its folder in the Explorer file tree; revealing
    // the folder next selects it and leaves it open.
    vscode.commands.registerCommand('pioProjects.revealInExplorer', async (node) => {
      await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(path.join(node.dir, 'platformio.ini')));
      await vscode.commands.executeCommand('revealInExplorer', vscode.Uri.file(node.dir));
    }),
    vscode.window.tabGroups.onDidChangeTabs(follow),
    vscode.window.tabGroups.onDidChangeTabGroups(follow),
    view.onDidChangeVisibility(follow),
    tree.onDidChangeTreeData(follow)
  );

  tree.refresh();
}

function deactivate() {}

module.exports = { activate, deactivate, _internal: { parseIni, lastBuild, commandFor, flashSegments } };
