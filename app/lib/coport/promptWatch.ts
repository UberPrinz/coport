import { PROMPT_LINE } from './serialExec'

export class PromptWatch {
    latest?: { text: string, writeSeq: number }

    observe (text: string, writeSeq: number): void {
        if (PROMPT_LINE.test(text)) {
            this.latest = { text, writeSeq }
        }
    }
}
