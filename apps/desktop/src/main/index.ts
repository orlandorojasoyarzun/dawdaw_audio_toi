import { app, BrowserWindow, dialog, ipcMain, type OpenDialogOptions } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";

import type { ExportOptions } from "../shared/sample";
import { EngineProcess, validExport } from "./engine";
import { PROJECT_EXTENSION, emptyProject, parse, serialize } from "./project";

// In development the engine is the binary built under engine/build. Override with DAWDAW_ENGINE.
function engineBinaryPath(): string {
  const exe = process.platform === "win32" ? "dawdaw_engine.exe" : "dawdaw_engine";
  return (
    process.env["DAWDAW_ENGINE"] ??
    join(app.getAppPath(), "../../engine/build/default/dawdaw_engine_artefacts/Debug", exe)
  );
}

function createWindow(): void {
  const win = new BrowserWindow({
    // Content size is 2x the 640x360 logical screen.
    width: 1280,
    height: 720,
    useContentSize: true,
    minWidth: 640,
    minHeight: 360,
    show: false,
    title: "dawdaw",
    backgroundColor: "#1f1f1f",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => win.show());

  if (process.env["ELECTRON_RENDERER_URL"]) {
    void win.loadURL(process.env["ELECTRON_RENDERER_URL"]);
  } else {
    void win.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

void app.whenReady().then(() => {
  const toWindows = (channel: string, ...payload: unknown[]) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(channel, ...payload);
  };
  const engine = new EngineProcess(engineBinaryPath(), {
    onSample: (track, sample) => (sample ? toWindows("engine:sample", track, sample) : toWindows("engine:unloaded", track)),
    onParams: (track, params) => toWindows("engine:params", track, params),
    onPlayhead: (track, positions) => toWindows("engine:playhead", track, positions),
    onLiveCutoff: (track, cutoffs) => toWindows("engine:livecutoff", track, cutoffs),
    onTransport: (transport) => toWindows("engine:transport", transport),
    onPattern: (track, pattern) => toWindows("engine:pattern", track, pattern),
    onClip: (track, slot, clip) => toWindows("engine:clip", track, slot, clip),
    onChannel: (track, channel) => toWindows("engine:channel", track, channel),
    onStepNow: (track, now) => toWindows("engine:stepnow", track, now),
    onOrder: (track, order) => toWindows("engine:order", track, order),
    onLevels: (levels) => toWindows("engine:levels", levels),
    onMaster: (volumeDb) => toWindows("engine:master", volumeDb),
    onExport: (event) => toWindows("engine:export", event),
  });
  engine.start();
  app.on("before-quit", () => engine.stop());

  // Fire-and-forget (send, not invoke): nothing waits for a reply, so no extra round trip.
  ipcMain.on("engine:send", (_event, command: unknown) => engine.send(command));

  // The file picker opens here, in the main process, so the renderer never supplies a path.
  ipcMain.handle("engine:open-sample", async (event, track: unknown) => {
    if (typeof track !== "number") return;
    const parent = BrowserWindow.fromWebContents(event.sender);
    const options: OpenDialogOptions = {
      title: "Open sample",
      properties: ["openFile"],
      filters: [{ name: "Audio", extensions: ["wav", "aif", "aiff", "flac", "mp3", "ogg"] }],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);

    const path = result.filePaths[0];
    if (!result.canceled && path) engine.load(track, path);
  });

  // Projects. Every path comes from a dialog opened here, never from the renderer.
  let projectFile: string | null = null;
  const notice = (text: string) => toWindows("engine:notice", text);
  const setProjectFile = (path: string | null) => {
    projectFile = path;
    for (const win of BrowserWindow.getAllWindows()) win.setTitle(path ? `dawdaw - ${basename(path, `.${PROJECT_EXTENSION}`)}` : "dawdaw");
  };
  const filters = [{ name: "dawdaw project", extensions: [PROJECT_EXTENSION] }];

  const saveProject = async (parent: BrowserWindow | null, askWhere: boolean) => {
    let path = projectFile;
    if (path === null || askWhere) {
      const options = { title: "Save project", defaultPath: path ?? "untitled", filters };
      const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return;
      path = extname(result.filePath) === "" ? `${result.filePath}.${PROJECT_EXTENSION}` : result.filePath;
    }
    try {
      await writeFile(path, serialize(engine.snapshot(), dirname(path)));
      setProjectFile(path);
      notice(`SAVED ${basename(path)}`.toUpperCase());
    } catch (err) {
      console.error(`[project] save failed: ${String(err)}`);
      notice("SAVE FAILED");
    }
  };

  const openProject = async (parent: BrowserWindow | null) => {
    const options: OpenDialogOptions = { title: "Open project", properties: ["openFile"], filters };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    const path = result.filePaths[0];
    if (result.canceled || !path) return;

    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch {
      notice("CANNOT READ FILE");
      return;
    }
    const project = parse(text, dirname(path));
    if (typeof project === "string") {
      notice(project);
      return;
    }
    const missing = engine.restore(project);
    engine.resetHistory();
    setProjectFile(path);
    notice(missing.length === 0 ? `LOADED ${basename(path)}`.toUpperCase() : `MISSING ${missing.length} SAMPLE: ${missing[0]}`.toUpperCase());
  };

  // Everything not saved is lost, so ask first.
  const newProject = async (parent: BrowserWindow | null) => {
    const options = {
      type: "question" as const,
      message: "Start a new project?",
      detail: "Anything you have not saved will be lost.",
      buttons: ["New project", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    };
    const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (result.response !== 0) return;
    engine.restore(emptyProject());
    engine.resetHistory();
    setProjectFile(null);
    notice("NEW PROJECT");
  };

  ipcMain.handle("project:run", async (event, action: unknown) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (action === "save" || action === "saveAs") await saveProject(parent, action === "saveAs");
    else if (action === "open") await openProject(parent);
    else if (action === "new") await newProject(parent);
  });

  // Export. The save dialog opens here, so the path the engine writes to is always one the user picked.
  let exportDir = app.getPath("music");
  ipcMain.handle("export:formats", () => engine.formats());
  ipcMain.handle("history:undo", () => engine.undo());
  ipcMain.handle("history:redo", () => engine.redo());
  ipcMain.on("export:cancel", () => engine.cancelExport());
  ipcMain.handle("export:run", async (event, options: unknown) => {
    if (engine.isExporting() || !validExport(options as ExportOptions, engine.formats())) return false;
    const chosen = options as ExportOptions;
    const parent = BrowserWindow.fromWebContents(event.sender);
    const name = projectFile ? basename(projectFile, `.${PROJECT_EXTENSION}`) : "untitled";
    const dialogOptions = {
      title: "Export",
      defaultPath: join(projectFile ? dirname(projectFile) : exportDir, `${name}.${chosen.format}`),
      filters: [{ name: chosen.format.toUpperCase(), extensions: [chosen.format] }],
    };
    // Development knob for tests that cannot click a native dialog: DAWDAW_EXPORT_TO=/path/to/file pnpm dev
    const forced = process.env["DAWDAW_EXPORT_TO"];
    const result = forced ? { canceled: false, filePath: forced } : parent ? await dialog.showSaveDialog(parent, dialogOptions) : await dialog.showSaveDialog(dialogOptions);
    if (result.canceled || !result.filePath) return false;
    const path = extname(result.filePath).toLowerCase() === `.${chosen.format}` ? result.filePath : `${result.filePath}.${chosen.format}`;
    exportDir = dirname(path);
    return engine.exportTo(chosen, path);
  });

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
