import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { Channel, Clip, ExportEvent, ExportOptions, LoadedSample, Pattern, PlayOrder, SamplerParams, Transport } from "../shared/sample";

// Only what the renderer needs, nothing more.
contextBridge.exposeInMainWorld("dawdaw", {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  engine: {
    send: (command: string): void => ipcRenderer.send("engine:send", command),
    openSample: (track: number): Promise<void> => ipcRenderer.invoke("engine:open-sample", track),
    runProject: (action: "save" | "saveAs" | "open" | "new"): Promise<void> => ipcRenderer.invoke("project:run", action),
    exportFormats: (): Promise<string[]> => ipcRenderer.invoke("export:formats"),
    runExport: (options: ExportOptions): Promise<boolean> => ipcRenderer.invoke("export:run", options),
    undo: (): Promise<boolean> => ipcRenderer.invoke("history:undo"),
    redo: (): Promise<boolean> => ipcRenderer.invoke("history:redo"),
    cancelExport: (): void => ipcRenderer.send("export:cancel"),
    onExport: (callback: (event: ExportEvent) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, event: ExportEvent) => callback(event);
      ipcRenderer.on("engine:export", listener);
      return () => ipcRenderer.removeListener("engine:export", listener);
    },
    onClip: (callback: (track: number, slot: number, clip: Clip | null) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, slot: number, clip: Clip | null) => callback(track, slot, clip);
      ipcRenderer.on("engine:clip", listener);
      return () => ipcRenderer.removeListener("engine:clip", listener);
    },
    onStepNow: (callback: (track: number, now: { slot: number; step: number } | null) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, now: { slot: number; step: number } | null) => callback(track, now);
      ipcRenderer.on("engine:stepnow", listener);
      return () => ipcRenderer.removeListener("engine:stepnow", listener);
    },
    onOrder: (callback: (track: number, order: PlayOrder) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, order: PlayOrder) => callback(track, order);
      ipcRenderer.on("engine:order", listener);
      return () => ipcRenderer.removeListener("engine:order", listener);
    },
    onChannel: (callback: (track: number, channel: Channel) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, channel: Channel) => callback(track, channel);
      ipcRenderer.on("engine:channel", listener);
      return () => ipcRenderer.removeListener("engine:channel", listener);
    },
    onLevels: (callback: (levels: number[]) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, levels: number[]) => callback(levels);
      ipcRenderer.on("engine:levels", listener);
      return () => ipcRenderer.removeListener("engine:levels", listener);
    },
    onMaster: (callback: (volumeDb: number) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, volumeDb: number) => callback(volumeDb);
      ipcRenderer.on("engine:master", listener);
      return () => ipcRenderer.removeListener("engine:master", listener);
    },
    onUnloaded: (callback: (track: number) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number) => callback(track);
      ipcRenderer.on("engine:unloaded", listener);
      return () => ipcRenderer.removeListener("engine:unloaded", listener);
    },
    onNotice: (callback: (text: string) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, text: string) => callback(text);
      ipcRenderer.on("engine:notice", listener);
      return () => ipcRenderer.removeListener("engine:notice", listener);
    },
    onSample: (callback: (track: number, sample: LoadedSample) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, sample: LoadedSample) => callback(track, sample);
      ipcRenderer.on("engine:sample", listener);
      return () => ipcRenderer.removeListener("engine:sample", listener);
    },
    onParams: (callback: (track: number, params: SamplerParams) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, params: SamplerParams) => callback(track, params);
      ipcRenderer.on("engine:params", listener);
      return () => ipcRenderer.removeListener("engine:params", listener);
    },
    onPlayhead: (callback: (track: number, positions: number[]) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, positions: number[]) => callback(track, positions);
      ipcRenderer.on("engine:playhead", listener);
      return () => ipcRenderer.removeListener("engine:playhead", listener);
    },
    onLiveCutoff: (callback: (track: number, cutoffs: number[]) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, cutoffs: number[]) => callback(track, cutoffs);
      ipcRenderer.on("engine:livecutoff", listener);
      return () => ipcRenderer.removeListener("engine:livecutoff", listener);
    },
    onPattern: (callback: (track: number, pattern: Pattern) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, track: number, pattern: Pattern) => callback(track, pattern);
      ipcRenderer.on("engine:pattern", listener);
      return () => ipcRenderer.removeListener("engine:pattern", listener);
    },
    onTransport: (callback: (transport: Transport) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, transport: Transport) => callback(transport);
      ipcRenderer.on("engine:transport", listener);
      return () => ipcRenderer.removeListener("engine:transport", listener);
    },
  },
});
