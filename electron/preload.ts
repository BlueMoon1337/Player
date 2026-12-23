import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ConsoleState, DesktopAPI, ImportProgress, LumenState, MenuCommand } from '../src/platform/types'

/**
 * Asks the desktop side. Electron wraps its errors ("Error invoking remote method 'x': Error: …");
 * only the message is kept, as it's shown.
 */
const invoke = (channel: string, ...args: unknown[]) =>
  ipcRenderer.invoke(channel, ...args).catch((e: Error) => {
    throw new Error(e.message.replace(/^Error invoking remote method '[^']*': (\w*Error: )?/, ''))
  })

const api: DesktopAPI = {
  platform: process.platform,
  library: {
    load: () => invoke('library:load'),
    pickImport: (kind) => invoke('library:pick', kind),
    importPaths: (paths) => invoke('library:import', paths),
    onImportProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, p: ImportProgress) => cb(p)
      ipcRenderer.on('library:import-progress', listener)
      return () => {
        ipcRenderer.removeListener('library:import-progress', listener)
      }
    },
    saveSong: (record) => invoke('library:save', record),
    removeFiles: (songId, files) => invoke('library:remove-files', songId, files),
    deleteSong: (songId) => invoke('library:delete', songId),
    restoreSong: (songId) => invoke('library:restore', songId),
    saveState: (state) => invoke('library:save-state', state),
    sizes: () => invoke('library:sizes'),
    reveal: (songId) => invoke('library:reveal', songId),
    loadSectionTimes: () => invoke('library:section-times'),
    saveSectionTimes: (data) => invoke('library:save-section-times', data),
  },
  clipboard: {
    readText: () => invoke('clipboard:read'),
    writeText: (text) => invoke('clipboard:write', text),
  },
  cues: {
    render: (lang, phrases) => invoke('cues:render', lang, phrases),
  },
  pads: {
    list: () => invoke('pads:list'),
    import: () => invoke('pads:import'),
    delete: (padId) => invoke('pads:delete', padId),
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
  setActive: (active) => ipcRenderer.send('app:active', active),
  setMenuState: (state) => ipcRenderer.send('app:menu-state', state),
  selfExport: {
    formats: () => invoke('app:export-formats'),
    save: (format) => invoke('app:export', format),
    show: () => invoke('app:show-export'),
    onProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, done: number | null) => cb(done)
      ipcRenderer.on('app:export-progress', listener)
      return () => {
        ipcRenderer.removeListener('app:export-progress', listener)
      }
    },
  },
  updates: {
    info: () => invoke('updates:info'),
    setToken: (token) => invoke('updates:set-token', token),
    check: () => invoke('updates:check'),
    install: () => invoke('updates:install'),
    onProgress: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, p: { received: number; total: number | null }) => cb(p)
      ipcRenderer.on('updates:progress', listener)
      return () => {
        ipcRenderer.removeListener('updates:progress', listener)
      }
    },
    pickPackage: () => invoke('updates:pick-package'),
    discardPackage: () => invoke('updates:discard-package'),
    installPackage: () => invoke('updates:install-package'),
    previous: () => invoke('updates:previous'),
    revert: () => invoke('updates:revert'),
    takeResult: () => invoke('updates:take-result'),
  },
  onFlush: (cb) => {
    const listener = () => {
      void Promise.resolve()
        .then(cb)
        .catch(() => {})
        .finally(() => ipcRenderer.send('app:flushed'))
    }
    ipcRenderer.on('app:flush', listener)
    return () => {
      ipcRenderer.removeListener('app:flush', listener)
    }
  },
  onMenu: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, cmd: MenuCommand) => cb(cmd)
    ipcRenderer.on('menu', listener)
    return () => {
      ipcRenderer.removeListener('menu', listener)
    }
  },
  console: {
    state: () => invoke('console:state'),
    onState: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, s: ConsoleState) => cb(s)
      ipcRenderer.on('console:state', listener)
      return () => {
        ipcRenderer.removeListener('console:state', listener)
      }
    },
    strips: (name) => invoke('console:strips', name),
    link: (name, targets) => invoke('console:link', name, targets),
    setMuted: (index, muted) => invoke('console:set-muted', index, muted),
    setLevel: (index, level) => invoke('console:set-level', index, level),
    search: () => invoke('console:search'),
    forget: (name) => invoke('console:forget', name),
  },
  lumen: {
    state: () => invoke('lumen:state'),
    onState: (cb) => {
      const listener = (_e: Electron.IpcRendererEvent, s: LumenState) => cb(s)
      ipcRenderer.on('lumen:state', listener)
      return () => {
        ipcRenderer.removeListener('lumen:state', listener)
      }
    },
    setLooking: (on) => void invoke('lumen:set-looking', on),
    play: (what, seconds) => invoke('lumen:play', what, seconds),
    pair: (code, cancel) => invoke('lumen:pair', code, cancel),
    forget: () => invoke('lumen:forget'),
  },
}

contextBridge.exposeInMainWorld('playerDesktop', api)
