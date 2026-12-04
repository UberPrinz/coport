import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { listRecentSubdirectories } from './localDirectoryService'
import { resolveLocalDirectoryPaths } from './openPathQueue'

function requireMainFrame (event: IpcMainInvokeEvent): void {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Local directory IPC requires the main window frame')
    }
}

function getDownloadsPath (isolatedDir: string): string {
    if (isolatedDir && process.env.COPORT_TEST_DOWNLOADS_DIR) {
        return resolve(process.env.COPORT_TEST_DOWNLOADS_DIR)
    }
    try {
        return app.getPath('downloads')
    } catch {
        return join(homedir(), 'Downloads')
    }
}

export function installLocalDirectoryIpc (isolatedDir: string): void {
    ipcMain.handle('coport-local-dir:list-downloads', (event, options?: { limit?: number }) => {
        requireMainFrame(event)
        return listRecentSubdirectories(getDownloadsPath(isolatedDir), { limit: options?.limit })
    })

    ipcMain.handle('coport-local-dir:resolve-paths', async (event, request?: Parameters<typeof resolveLocalDirectoryPaths>[0]) => {
        requireMainFrame(event)
        if (!request || !Array.isArray(request.paths) || request.paths.some(path => typeof path !== 'string') ||
            typeof request.allowFileParent !== 'boolean' || (request.cwd !== undefined && typeof request.cwd !== 'string')) {
            throw new Error('Invalid local directory path request')
        }
        return resolveLocalDirectoryPaths(request, (path, errorCode) => {
            console.warn('coport: could not resolve local directory', { path, errorCode })
        })
    })
}
