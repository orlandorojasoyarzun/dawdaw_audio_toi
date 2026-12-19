import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

import type { LoadedSample, SamplerParams } from "../shared/sample";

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
    openSample: (): Promise<void> => ipcRenderer.invoke("engine:open-sample"),
    onSample: (callback: (sample: LoadedSample) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, sample: LoadedSample) => callback(sample);
      ipcRenderer.on("engine:sample", listener);
      return () => ipcRenderer.removeListener("engine:sample", listener);
    },
    onParams: (callback: (params: SamplerParams) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, params: SamplerParams) => callback(params);
      ipcRenderer.on("engine:params", listener);
      return () => ipcRenderer.removeListener("engine:params", listener);
    },
    onPlayhead: (callback: (positions: number[]) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, positions: number[]) => callback(positions);
      ipcRenderer.on("engine:playhead", listener);
      return () => ipcRenderer.removeListener("engine:playhead", listener);
    },
  },
});
