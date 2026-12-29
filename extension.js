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
  flash: 'Flash Last Binary',
  clean: 'Clean',
};
const MONITORS = new Set(['monitor', 'monitorLog', 'uploadMonitor']);
const USES_PORT = new Set(['upload', 'flash', ...MONITORS]);

const config = () => vscode.workspace.getConfiguration('pioProjects');

// ---------- platformio.ini and saved binaries ----------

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

// The binary saved by scripts/save_binaries.py in bin/<env>/, or null when there is none
// or an image is missing.
function savedBinary(dir, env) {
  const folder = path.join(dir, 'bin', env);
  const manifestPath = path.join(folder, 'flash.json');
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!Array.isArray(manifest.images) || manifest.images.length === 0) return null;
    if (!manifest.images.every((i) => i.offset && i.file && fs.existsSync(path.join(folder, i.file)))) return null;
    return { folder, manifestPath, manifest, time: fs.statSync(manifestPath).mtimeMs };
  } catch {
    return null;
  }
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
      const project = { kind: 'project', dir, ini: uri, name: path.basename(dir), sortKey: rel.replace(/\\/g, '/') };
      project.envNodes = envs.map((env) => {
        const saved = savedBinary(dir, env);
        return { kind: 'env', project, env, isDefault: defaultEnvs.includes(env), binTime: saved ? saved.time : null };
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
      return item;
    }
    const item = new vscode.TreeItem(node.env, C.None);
    item.id = node.project.dir + '|' + node.env;
    item.description = node.isDefault ? '*' : '';
    item.tooltip = node.binTime !== null ? `Last binary built ${age(node.binTime)}` : undefined;
    // "pioEnvBin" adds Flash Last Binary to the right-click menu.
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

function git(cwd, args) {
  return new Promise((resolve) => execFile('git', args, { cwd }, (err) => resolve(!err)));
}

// With pioProjects.gitAddSavedBinaries, a saved binary git does not track yet is added,
// so it is committed with the code.
async function gitAddSaved(saved) {
  const files = [saved.manifestPath, ...saved.manifest.images.map((i) => path.join(saved.folder, i.file))];
  for (const f of files) {
    if (!(await git(saved.folder, ['ls-files', '--error-unmatch', f]))) await git(saved.folder, ['add', f]);
  }
}

// The env's own monitor_filters, as pio resolves them, since filters given on the command line replace them.
function monitorFilters(dir, env) {
  return new Promise((resolve) => {
    execFile(pioPath(), ['project', 'config', '-d', dir, '--json-output'], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try {
        const section = JSON.parse(stdout).find(([name]) => name === 'env:' + env);
        const option = section && section[1].find(([k]) => k === 'monitor_filters');
        const value = option ? option[1] : [];
        resolve(Array.isArray(value) ? value : splitList(String(value)));
      } catch {
        resolve(null);
      }
    });
  });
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
      const saved = savedBinary(dir, env);
      const m = saved.manifest;
      const [cmd, lead] = esptoolCommand();
      const write = (await esptoolVersion()) >= 5 ? 'write-flash' : 'write_flash';
      const args = [...lead, '-c', m.chip || 'auto'];
      if (m.port) args.push('-p', String(m.port));
      if (m.baud) args.push('-b', String(m.baud));
      args.push(write);
      if (m.flashMode) args.push('-fm', m.flashMode);
      if (m.flashFreq) args.push('-ff', m.flashFreq);
      for (const i of m.images) args.push(String(i.offset), i.file);
      return [cmd, args, saved.folder];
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
    const saved = savedBinary(project.dir, env);
    if (!saved) return vscode.window.showWarningMessage(`PIO Projects: ${project.name} has no saved binary in bin/${env}.`);
    if (config().get('gitAddSavedBinaries')) await gitAddSaved(saved);
    vscode.window.setStatusBarMessage(`PIO Projects: flashing ${project.name} (${env}), built ${age(saved.time)}`, 8000);
  }

  const [command, args, cwd] = await commandFor(project.dir, env, action);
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

function activate(context) {
  const tree = new ProjectTree();
  const view = vscode.window.createTreeView('pioProjects', { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(view);

  let timer;
  const refreshSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(() => tree.refresh(), 300);
  };
  const watchers = ['**/platformio.ini', '**/bin/*/flash.json'].map((g) => vscode.workspace.createFileSystemWatcher(g));
  for (const w of watchers) {
    w.onDidChange(refreshSoon);
    w.onDidCreate(refreshSoon);
    w.onDidDelete(refreshSoon);
  }
  context.subscriptions.push(
    ...watchers,
    vscode.workspace.onDidChangeWorkspaceFolders(refreshSoon),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration('pioProjects.exclude') && refreshSoon())
  );

  const revealProjectOf = async (fsPath, focus) => {
    const project = tree.projectFor(fsPath);
    if (!project) return false;
    await view.reveal(project, { select: true, focus, expand: focus });
    return true;
  };

  for (const action of Object.keys(ACTIONS)) {
    context.subscriptions.push(vscode.commands.registerCommand('pioProjects.' + action, (node) => runAction(node, action)));
  }
  context.subscriptions.push(
    vscode.commands.registerCommand('pioProjects.refresh', () => tree.refresh()),
    vscode.commands.registerCommand('pioProjects.openFolder', (node) => vscode.env.openExternal(vscode.Uri.file(node.dir))),
    vscode.commands.registerCommand('pioProjects.openIni', (node) => vscode.window.showTextDocument(node.ini)),
    vscode.commands.registerCommand('pioProjects.reveal', async (uri) => {
      const target = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
      if (!target) return;
      if (!(await revealProjectOf(target.fsPath, true))) {
        vscode.window.showInformationMessage('PIO Projects: no PlatformIO project contains this folder.');
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor || !view.visible || editor.document.uri.scheme !== 'file') return;
      if (!config().get('followActiveEditor')) return;
      revealProjectOf(editor.document.uri.fsPath, false).catch(() => {});
    })
  );

  tree.refresh();
}

function deactivate() {}

module.exports = { activate, deactivate, _internal: { parseIni, savedBinary, commandFor } };
