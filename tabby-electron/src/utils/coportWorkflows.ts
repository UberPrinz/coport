import { execFile } from 'node:child_process'
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const COPORT_WORKFLOW_NAMES = ['Open Coport here.workflow', 'Paste path into Coport.workflow'] as const

function shellQuote (value: string): string {
    return '\'' + value.replace(/'/g, '\'\\\'\'') + '\''
}

function plist (body: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`
}

function serviceInfo (name: string): string {
    return plist(`    <key>NSServices</key>
    <array>
        <dict>
            <key>NSBackgroundColorName</key><string>background</string>
            <key>NSIconName</key><string>NSActionTemplate</string>
            <key>NSMenuItem</key>
            <dict>
                <key>default</key><string>${name}</string>
            </dict>
            <key>NSMessage</key><string>runWorkflowAsService</string>
            <key>NSRequiredContext</key>
            <dict>
                <key>NSApplicationIdentifier</key><string>com.apple.finder</string>
            </dict>
            <key>NSSendFileTypes</key>
            <array>
                <string>public.item</string>
            </array>
        </dict>
    </array>`)
}

function workflowDocument (command: string): string {
    const escaped = command.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;')
    return plist(`    <key>AMApplicationBuild</key><string>444.38</string>
    <key>AMApplicationVersion</key><string>2.9</string>
    <key>AMDocumentVersion</key><string>2</string>
    <key>actions</key>
    <array>
        <dict>
            <key>action</key>
            <dict>
                <key>AMAccepts</key>
                <dict>
                    <key>Container</key><string>List</string>
                    <key>Optional</key><true/>
                    <key>Types</key>
                    <array>
                        <string>com.apple.cocoa.string</string>
                    </array>
                </dict>
                <key>AMActionVersion</key><string>2.0.3</string>
                <key>AMApplication</key>
                <array>
                    <string>Automator</string>
                </array>
                <key>AMParameterProperties</key>
                <dict>
                    <key>COMMAND_STRING</key><dict/>
                    <key>CheckedForUserDefaultShell</key><dict/>
                    <key>inputMethod</key><dict/>
                    <key>shell</key><dict/>
                    <key>source</key><dict/>
                </dict>
                <key>AMProvides</key>
                <dict>
                    <key>Container</key><string>List</string>
                    <key>Types</key>
                    <array>
                        <string>com.apple.cocoa.string</string>
                    </array>
                </dict>
                <key>ActionBundlePath</key><string>/System/Library/Automator/Run Shell Script.action</string>
                <key>ActionName</key><string>Run Shell Script</string>
                <key>ActionParameters</key>
                <dict>
                    <key>COMMAND_STRING</key><string>${escaped}</string>
                    <key>CheckedForUserDefaultShell</key><true/>
                    <key>inputMethod</key><integer>1</integer>
                    <key>shell</key><string>/bin/sh</string>
                    <key>source</key><string></string>
                </dict>
                <key>BundleIdentifier</key><string>com.apple.RunShellScript</string>
                <key>CFBundleVersion</key><string>2.0.3</string>
                <key>CanShowSelectedItemsWhenRun</key><false/>
                <key>CanShowWhenRun</key><true/>
                <key>Class Name</key><string>RunShellScriptAction</string>
                <key>InputUUID</key><string>CDBAB8D4-B8B8-4FBB-9115-B4082FB99E1C</string>
                <key>OutputUUID</key><string>96B5890B-A95F-4BF2-8E5A-38E07A849C33</string>
                <key>UUID</key><string>62251AFB-502C-4EA0-821C-D9B8CA96E6EE</string>
                <key>isViewVisible</key><true/>
                <key>arguments</key>
                <dict>
                    <key>0</key>
                    <dict>
                        <key>default value</key><integer>0</integer>
                        <key>name</key><string>inputMethod</string>
                        <key>required</key><string>0</string>
                        <key>type</key><string>0</string>
                        <key>uuid</key><string>0</string>
                    </dict>
                    <key>1</key>
                    <dict>
                        <key>default value</key><string></string>
                        <key>name</key><string>source</string>
                        <key>required</key><string>0</string>
                        <key>type</key><string>0</string>
                        <key>uuid</key><string>1</string>
                    </dict>
                    <key>2</key>
                    <dict>
                        <key>default value</key><false/>
                        <key>name</key><string>CheckedForUserDefaultShell</string>
                        <key>required</key><string>0</string>
                        <key>type</key><string>0</string>
                        <key>uuid</key><string>2</string>
                    </dict>
                    <key>3</key>
                    <dict>
                        <key>default value</key><string></string>
                        <key>name</key><string>COMMAND_STRING</string>
                        <key>required</key><string>0</string>
                        <key>type</key><string>0</string>
                        <key>uuid</key><string>3</string>
                    </dict>
                    <key>4</key>
                    <dict>
                        <key>default value</key><string>/bin/sh</string>
                        <key>name</key><string>shell</string>
                        <key>required</key><string>0</string>
                        <key>type</key><string>0</string>
                        <key>uuid</key><string>4</string>
                    </dict>
                </dict>
                <key>nibPath</key><string>/System/Library/Automator/Run Shell Script.action/Contents/Resources/Base.lproj/main.nib</string>
            </dict>
            <key>isViewVisible</key><true/>
        </dict>
    </array>
    <key>connectors</key><dict/>
    <key>workflowMetaData</key>
    <dict>
        <key>applicationBundleID</key><string>com.apple.finder</string>
        <key>applicationBundleIDsByPath</key>
        <dict>
            <key>/System/Library/CoreServices/Finder.app</key><string>com.apple.finder</string>
        </dict>
        <key>applicationPath</key><string>/System/Library/CoreServices/Finder.app</string>
        <key>applicationPaths</key>
        <array>
            <string>/System/Library/CoreServices/Finder.app</string>
        </array>
        <key>inputTypeIdentifier</key><string>com.apple.Automator.fileSystemObject</string>
        <key>outputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
        <key>presentationMode</key><integer>15</integer>
        <key>processesInput</key><integer>0</integer>
        <key>serviceApplicationBundleID</key><string>com.apple.finder</string>
        <key>serviceApplicationPath</key><string>/System/Library/CoreServices/Finder.app</string>
        <key>serviceInputTypeIdentifier</key><string>com.apple.Automator.fileSystemObject</string>
        <key>serviceOutputTypeIdentifier</key><string>com.apple.Automator.nothing</string>
        <key>serviceProcessesInput</key><integer>0</integer>
        <key>systemImageName</key><string>NSActionTemplate</string>
        <key>useAutomaticInputType</key><integer>0</integer>
        <key>workflowTypeIdentifier</key><string>com.apple.Automator.servicesMenu</string>
    </dict>`)
}

function openCommand (appBundlePath: string): string {
    // Rotate each original argument out of "$@" and append its converted path.
    // Shell expansion preserves newlines at the end of parent directory names.
    return `[ "$#" -gt 0 ] || exit 0
for item in "$@"; do
    shift
    if [ -f "$item" ]; then
        item=\${item%/*}
        item=\${item:-/}
    fi
    set -- "$@" "$item"
done
exec /usr/bin/open -a ${shellQuote(appBundlePath)} "$@"`
}

export function installCoportWorkflows (appBundlePath: string, servicesDir: string): string[] {
    const executable = shellQuote(join(appBundlePath, 'Contents', 'MacOS', 'Coport'))
    const commands = [
        openCommand(appBundlePath),
        `[ "$#" -gt 0 ] || exit 0
/usr/bin/nohup ${executable} paste --escape "$1" </dev/null >/dev/null 2>&1 &`,
    ]
    return COPORT_WORKFLOW_NAMES.map((name, index) => {
        const workflow = join(servicesDir, name)
        const contents = join(workflow, 'Contents')
        mkdirSync(contents, { recursive: true })
        const staging = mkdtempSync(join(contents, '.install-'))
        try {
            writeFileSync(join(staging, 'Info.plist'), serviceInfo(name.slice(0, -'.workflow'.length)))
            writeFileSync(join(staging, 'document.wflow'), workflowDocument(commands[index]))
            renameSync(join(staging, 'Info.plist'), join(contents, 'Info.plist'))
            renameSync(join(staging, 'document.wflow'), join(contents, 'document.wflow'))
        } finally {
            rmSync(staging, { recursive: true, force: true })
        }
        return workflow
    })
}

export function removeCoportWorkflows (servicesDir: string): void {
    const errors: unknown[] = []
    for (const name of COPORT_WORKFLOW_NAMES) {
        try {
            rmSync(join(servicesDir, name), { recursive: true, force: true })
        } catch (error) {
            errors.push(error)
        }
    }
    if (errors.length) {
        throw new AggregateError(errors, errors.map(String).join(', '))
    }
}

export function areCoportWorkflowsInstalled (servicesDir: string): boolean {
    try {
        return COPORT_WORKFLOW_NAMES.every(name => ['Info.plist', 'document.wflow'].every(file => {
            const stat = lstatSync(join(servicesDir, name, 'Contents', file), { throwIfNoEntry: false })
            return !!stat?.isFile() && stat.size > 0
        }))
    } catch {
        return false
    }
}

export function refreshCoportWorkflowServices (): Promise<void> {
    return new Promise(resolve => {
        execFile('/System/Library/CoreServices/pbs', ['-update'], { timeout: 3000 }, () => resolve())
    })
}
