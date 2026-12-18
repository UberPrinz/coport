import { Component } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { BaseComponent, NotificationsService } from 'tabby-core'
import { SFTPFile } from '../session/sftp'
import { FileBackend } from '../api/fileBackend'
import { BatchDeleteResult, runBatchDelete, verifyDirectoryNotSymlink } from '../utils/filePanelBatch'

/** @hidden */
@Component({
    templateUrl: './sftpDeleteModal.component.pug',
})
export class SFTPDeleteModalComponent extends BaseComponent {
    sftp: FileBackend
    item?: SFTPFile
    items?: SFTPFile[]
    shouldContinue?: () => boolean
    progressMessage = ''
    completedTop = 0
    totalTop = 0
    failedCount = 0
    cancelled = false
    private closed = false

    constructor (
        private modalInstance: NgbActiveModal,
        private notifications: NotificationsService,
    ) {
        super()
    }

    async ngOnInit (): Promise<void> {
        this.destroyed$.subscribe(() => {
            this.cancelled = true
        })

        if (this.items && this.items.length > 0) {
            this.totalTop = this.items.length
            try {
                const result = await runBatchDelete(
                    this.items,
                    this.sftp,
                    () => !this.isStopped(),
                    progress => {
                        this.completedTop = progress.completedTop
                        this.totalTop = progress.totalTop
                        this.progressMessage = progress.currentPath
                        this.failedCount = progress.failedCount
                    },
                )
                this.closeWithResult(result)
            } catch (error) {
                this.notifications.error(error instanceof Error ? error.message : String(error))
                if (!this.closed) {
                    this.closed = true
                    this.modalInstance.dismiss(error)
                }
            }
            return
        }

        if (!this.item) {
            this.closeWithResult(undefined)
            return
        }

        try {
            await this.run(this.item)
            this.closeWithResult(undefined)
        } catch (error) {
            this.notifications.error(error instanceof Error ? error.message : String(error))
            if (!this.closed) {
                this.closed = true
                this.modalInstance.dismiss(error)
            }
        }
    }

    private closeWithResult (result: BatchDeleteResult | undefined): void {
        if (this.closed) {
            return
        }
        this.closed = true
        this.modalInstance.close(result)
    }

    cancel (): void {
        this.cancelled = true
        if (!this.items || this.items.length === 0) {
            this.closeWithResult(undefined)
        }
    }

    private isStopped (): boolean {
        if (this.cancelled) {
            return true
        }
        if (this.shouldContinue && !this.shouldContinue()) {
            this.cancelled = true
            return true
        }
        return false
    }

    async run (file: SFTPFile): Promise<void> {
        if (this.isStopped()) {
            return
        }
        this.progressMessage = file.fullPath

        if (file.isDirectory && !file.isSymlink) {
            const linkCheck = await verifyDirectoryNotSymlink(file.fullPath, this.sftp)
            if (this.isStopped()) {
                return
            }
            if (linkCheck === 'symlink') {
                throw new Error(`Refusing to recurse into symlink: ${file.fullPath}`)
            }
            const children = await this.sftp.readdir(file.fullPath)
            if (this.isStopped()) {
                return
            }
            for (const child of children) {
                await this.run(child)
                if (this.isStopped()) {
                    break
                }
            }
            if (!this.isStopped()) {
                await this.sftp.rmdir(file.fullPath)
            }
        } else {
            await this.sftp.unlink(file.fullPath)
        }
    }
}
