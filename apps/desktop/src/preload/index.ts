import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { LoadedSample, Pattern, SamplerParams, Transport } from "../shared/sample";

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
