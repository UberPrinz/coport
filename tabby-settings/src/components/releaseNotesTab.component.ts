/* eslint-disable @typescript-eslint/explicit-module-boundary-types */
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { marked } from '../../node_modules/marked/lib/marked.esm.js'
import { Component, Injector, Optional, SecurityContext } from '@angular/core'
import { DomSanitizer } from '@angular/platform-browser'
import { BaseTabComponent, COPORT_LINKS, LogService, Logger, PlatformService, TranslateService } from 'tabby-core'
import {
    applyReleasesPageOutcome,
    parseReleasesResponse,
    ReleaseNotesPageError,
    ReleaseNotesPageOk,
    ReleasesResponseEmpty,
} from '../utils/releaseNotes'

export interface Release {
    name: string
    version: string
    content: string
    date: Date
}

/** @hidden */
@Component({
    selector: 'release-notes-tab',
    templateUrl: './releaseNotesTab.component.pug',
    styleUrls: ['./releaseNotesTab.component.scss'],
})
export class ReleaseNotesComponent extends BaseTabComponent {
    releases: Release[] = []
    lastPage = 0
    loading = false
    hasMore = true
    emptyState = false
    errorState = false
    private logger?: Logger

    constructor (
        translate: TranslateService,
        injector: Injector,
        private domSanitizer: DomSanitizer,
        private platform: PlatformService,
        @Optional() log?: LogService,
    ) {
        super(injector)
        this.logger = log?.create('coport-release-notes')
        this.setTitle(translate.instant(_('Release notes')))
        this.loadReleases(1)
    }

    async loadReleases (page: number): Promise<void> {
        if (this.loading || !this.hasMore) {
            return
        }
        this.loading = true
        try {
            const response = await fetch(`${COPORT_LINKS.releasesApi}?page=${page}`, {
                headers: { Accept: 'application/vnd.github.v3+json' },
            })
            let rawBody: unknown = null
            if (response.status === 200) {
                try {
                    rawBody = await response.json()
                } catch {
                    this.applyPageOutcome(page, { kind: 'error', errorClass: 'parse' })
                    this.logger?.warn(`[coport-release-notes] page=${page} status=${response.status} count=0 outcome=error errorClass=parse`)
                    return
                }
            }
            const parsed = parseReleasesResponse(response.status, rawBody)
            if (parsed.kind === 'ok') {
                const items = parsed.releases.map(r => ({
                    name: r.name,
                    version: r.version,
                    content: this.domSanitizer.sanitize(SecurityContext.HTML, marked(r.body)) ?? '',
                    date: r.date,
                }))
                this.applyPageOutcome(page, { kind: 'ok', releases: items })
                this.logger?.debug(`[coport-release-notes] page=${page} status=${response.status} count=${items.length} outcome=ok`)
            } else if (parsed.kind === 'empty') {
                this.applyPageOutcome(page, parsed)
                this.logger?.info(`[coport-release-notes] page=${page} status=${response.status} count=0 outcome=empty`)
            } else {
                this.applyPageOutcome(page, parsed)
                this.logger?.warn(`[coport-release-notes] page=${page} status=${response.status} count=0 outcome=error errorClass=${parsed.errorClass}`)
            }
        } catch {
            this.applyPageOutcome(page, { kind: 'error', errorClass: 'network' })
            this.logger?.warn(`[coport-release-notes] page=${page} status=0 count=0 outcome=error errorClass=network`)
        } finally {
            this.loading = false
        }
    }

    private applyPageOutcome (page: number, outcome: ReleaseNotesPageOk<Release> | ReleasesResponseEmpty | ReleaseNotesPageError): void {
        const next = applyReleasesPageOutcome(
            {
                releases: this.releases,
                lastPage: this.lastPage,
                hasMore: this.hasMore,
                emptyState: this.emptyState,
                errorState: this.errorState,
            },
            page,
            outcome,
        )
        this.releases = next.releases
        this.lastPage = next.lastPage
        this.hasMore = next.hasMore
        this.emptyState = next.emptyState
        this.errorState = next.errorState
    }

    onScrolled (): void {
        if (!this.loading && this.hasMore && this.lastPage > 0) {
            this.loadReleases(this.lastPage + 1)
        }
    }

    openReleasesOnGitHub (): void {
        this.platform.openExternal(COPORT_LINKS.releases)
    }
}
