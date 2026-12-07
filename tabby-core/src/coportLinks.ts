const repository = 'https://github.com/UberPrinz/coport'
const releasesApi = 'https://api.github.com/repos/UberPrinz/coport/releases'

export const COPORT_LINKS = {
    repository,
    newIssue: `${repository}/issues/new`,
    releases: `${repository}/releases`,
    releasesApi,
    latestReleaseApi: `${releasesApi}/latest`,
    website: repository,
    cwdDetectionDoc: `${repository}#remote-working-directory-detection`,
} as const
