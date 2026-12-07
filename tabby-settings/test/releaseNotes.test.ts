import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyReleasesPageOutcome, parseReleasesResponse } from '../src/utils/releaseNotes.ts'

describe('parseReleasesResponse', () => {
    it('returns ok for 200 with a non-empty array and falls back missing name/body', () => {
        const result = parseReleasesResponse(200, [
            {
                name: 'Coport 0.1.0',
                tag_name: 'v0.1.0',
                body: 'Initial release notes',
                created_at: '2026-12-07T00:00:00Z',
            },
            {
                name: '   ',
                tag_name: 'v0.1.1',
                body: null,
                created_at: '2026-12-08T00:00:00Z',
            },
            {
                tag_name: 'v0.1.2',
                published_at: '2026-12-09T00:00:00Z',
            },
        ])

        assert.equal(result.kind, 'ok')
        assert.equal(result.releases.length, 3)
        assert.equal(result.releases[0].name, 'Coport 0.1.0')
        assert.equal(result.releases[0].version, 'v0.1.0')
        assert.equal(result.releases[0].body, 'Initial release notes')
        assert.equal(result.releases[0].date.toISOString(), '2026-12-07T00:00:00.000Z')

        assert.equal(result.releases[1].name, 'v0.1.1')
        assert.equal(result.releases[1].version, 'v0.1.1')
        assert.equal(result.releases[1].body, '')

        assert.equal(result.releases[2].name, 'v0.1.2')
        assert.equal(result.releases[2].body, '')
        assert.equal(result.releases[2].date.toISOString(), '2026-12-09T00:00:00.000Z')
    })

    it('returns empty for 200 with an empty array', () => {
        assert.deepEqual(parseReleasesResponse(200, []), { kind: 'empty' })
    })

    it('returns http error for non-200 statuses', () => {
        assert.deepEqual(parseReleasesResponse(403, { message: 'rate limit' }), { kind: 'error', errorClass: 'http' })
        assert.deepEqual(parseReleasesResponse(404, { message: 'not found' }), { kind: 'error', errorClass: 'http' })
        assert.deepEqual(parseReleasesResponse(500, []), { kind: 'error', errorClass: 'http' })
    })

    it('returns parse error for non-array bodies or malformed array elements on 200', () => {
        assert.deepEqual(parseReleasesResponse(200, { message: 'unexpected' }), { kind: 'error', errorClass: 'parse' })
        assert.deepEqual(parseReleasesResponse(200, null), { kind: 'error', errorClass: 'parse' })
        assert.deepEqual(parseReleasesResponse(200, 'not-an-array'), { kind: 'error', errorClass: 'parse' })
        assert.deepEqual(parseReleasesResponse(200, [null]), { kind: 'error', errorClass: 'parse' })
    })
})

describe('applyReleasesPageOutcome', () => {
    const initial = {
        releases: [] as Array<{ name: string, version: string }>,
        lastPage: 0,
        hasMore: true,
        emptyState: false,
        errorState: false,
    }

    it('sets emptyState only on an empty first page and stops pagination cleanly on empty subsequent pages', () => {
        const emptyFirst = applyReleasesPageOutcome(initial, 1, { kind: 'empty' })
        assert.deepEqual(emptyFirst, {
            releases: [],
            lastPage: 0,
            hasMore: false,
            emptyState: true,
            errorState: false,
        })

        const page1 = applyReleasesPageOutcome(initial, 1, {
            kind: 'ok',
            releases: [{ name: 'Coport 0.1.0', version: 'v0.1.0' }],
        })
        const emptySecond = applyReleasesPageOutcome(page1, 2, { kind: 'empty' })
        assert.deepEqual(emptySecond, {
            releases: [{ name: 'Coport 0.1.0', version: 'v0.1.0' }],
            lastPage: 1,
            hasMore: false,
            emptyState: false,
            errorState: false,
        })
    })

    it('preserves loaded releases and surfaces errorState when a subsequent page fails', () => {
        const page1 = applyReleasesPageOutcome(initial, 1, {
            kind: 'ok',
            releases: [{ name: 'Coport 0.1.0', version: 'v0.1.0' }],
        })

        for (const errorClass of ['http', 'parse', 'network'] as const) {
            const failedPage2 = applyReleasesPageOutcome(page1, 2, { kind: 'error', errorClass })
            assert.deepEqual(failedPage2, {
                releases: [{ name: 'Coport 0.1.0', version: 'v0.1.0' }],
                lastPage: 1,
                hasMore: false,
                emptyState: false,
                errorState: true,
            })
        }

        const failedPage1 = applyReleasesPageOutcome(initial, 1, { kind: 'error', errorClass: 'http' })
        assert.deepEqual(failedPage1, {
            releases: [],
            lastPage: 0,
            hasMore: false,
            emptyState: false,
            errorState: true,
        })
    })
})
