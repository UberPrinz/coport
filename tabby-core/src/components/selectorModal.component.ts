import { firstBy } from 'thenby'
import { Component, Input, HostListener, ViewChildren, QueryList, ElementRef, OnInit, OnDestroy } from '@angular/core' // eslint-disable-line @typescript-eslint/no-unused-vars
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import FuzzySearch from 'fuzzy-search'
import { orderMatchedSiblings, SelectorOption } from '../api/selector'

/** @hidden */
@Component({
    selector: 'selector-modal',
    templateUrl: './selectorModal.component.pug',
    styleUrls: ['./selectorModal.component.scss'],
})
export class SelectorModalComponent<T> implements OnInit, OnDestroy {
    @Input() options: SelectorOption<T>[]
    @Input() filteredOptions: SelectorOption<T>[] = []
    @Input() filter = ''
    @Input() name: string
    @Input() selectedIndex = 0
    @Input() onRefresh?: () => Promise<SelectorOption<T>[]>
    @Input() refreshTooltip?: string
    hasGroups = false
    refreshing = false
    refreshError: string | null = null
    @ViewChildren('item') itemChildren: QueryList<ElementRef>
    private preventEdit: boolean
    private destroyed = false
    private inFlightRefresh: Promise<void> | null = null

    constructor (public modalInstance: NgbActiveModal) {
        this.preventEdit = false
    }

    ngOnInit (): void {
        this.onFilterChange()
        this.hasGroups = this.options.some(x => x.group)
    }

    ngOnDestroy (): void {
        this.destroyed = true
    }

    @HostListener('keydown', ['$event']) onKeyDown (event: KeyboardEvent): void {
        if (event.key === 'Escape') {
            this.close()
            return
        }
        if (this.onRefresh && (event.key === 'F5' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r'))) {
            event.preventDefault()
            event.stopPropagation()
            void this.refresh()
            return
        }
        if (event.key === 'Enter' && (event.target as HTMLElement | null)?.closest('button')) {
            return
        }
        if (this.filteredOptions.length > 0) {
            if (event.key === 'PageUp' || event.key === 'ArrowUp' && event.metaKey) {
                this.selectedIndex -= Math.min(10, Math.max(1, this.selectedIndex))
                event.preventDefault()
            } else if (event.key === 'PageDown' || event.key === 'ArrowDown' && event.metaKey) {
                this.selectedIndex += Math.min(10, Math.max(1, this.filteredOptions.length - this.selectedIndex - 1))
                event.preventDefault()
            } else if (event.key === 'ArrowUp') {
                this.selectedIndex--
                event.preventDefault()
            } else if (event.key === 'ArrowDown') {
                this.selectedIndex++
                event.preventDefault()
            } else if (event.key === 'Enter') {
                this.selectOption(this.filteredOptions[this.selectedIndex])
            } else if (event.key === 'Backspace' && !this.preventEdit) {
                if (this.canEditSelected()) {
                    event.preventDefault()
                    this.filter = this.filteredOptions[this.selectedIndex].freeInputEquivalent!
                    this.onFilterChange()
                } else {
                    this.preventEdit = true
                }
            }

            this.selectedIndex = (this.selectedIndex + this.filteredOptions.length) % this.filteredOptions.length

            Array.from(this.itemChildren)[this.selectedIndex]?.nativeElement.scrollIntoView({
                behavior: 'smooth',
                block: 'nearest',
            })
        }
    }

    @HostListener('keyup', ['$event']) onKeyUp (event: KeyboardEvent): void {
        if (event.key === 'Backspace' && this.preventEdit) {
            this.preventEdit = false
        }
    }

    refresh (): Promise<void> {
        if (!this.onRefresh || this.destroyed) {
            return Promise.resolve()
        }
        if (this.inFlightRefresh) {
            return this.inFlightRefresh
        }
        const selectedOption = this.filteredOptions[this.selectedIndex] as SelectorOption<T> | undefined
        const previousKey = selectedOption ? this.optionIdentity(selectedOption) : null
        const loader = this.onRefresh
        this.refreshing = true
        this.refreshError = null
        const task = (async () => {
            try {
                const refreshed = await loader()
                if (this.destroyed) {
                    return
                }
                this.refreshError = null
                this.options = refreshed
                this.hasGroups = this.options.some(x => x.group)
                this.onFilterChange()
                if (previousKey !== null && this.filteredOptions.length > 0) {
                    const matchedIndex = this.filteredOptions.findIndex(option => this.optionIdentity(option) === previousKey)
                    if (matchedIndex >= 0) {
                        this.selectedIndex = matchedIndex
                    }
                }
            } catch (err) {
                console.error('Failed to refresh selector options', err)
                if (!this.destroyed) {
                    const detail = err instanceof Error ? err.message : ''
                    this.refreshError = detail || '请检查设备后重试'
                }
            }
        })().finally(() => {
            this.refreshing = false
            if (this.inFlightRefresh === task) {
                this.inFlightRefresh = null
            }
        })
        this.inFlightRefresh = task
        return task
    }

    onFilterChange (): void {
        const f = this.filter.trim().toLowerCase()
        if (!f) {
            this.filteredOptions = this.options.slice().sort(
                firstBy<SelectorOption<T>, number>(x => x.weight ?? 0)
                    .thenBy<string>(x => x.group ?? '')
                    .thenBy<string>(x => x.name),
            )
                .filter(x => !x.freeInputPattern)
        } else {
            // eslint-disable-next-line @typescript-eslint/restrict-plus-operands
            this.filteredOptions = new FuzzySearch(
                this.options,
                ['name', 'group', 'description'],
                { sort: true },
            ).search(f)

            this.options.filter(x => x.freeInputPattern).sort(firstBy<SelectorOption<T>, number>(x => x.weight ?? 0)).forEach(freeOption => {
                if (!this.filteredOptions.includes(freeOption)) {
                    this.filteredOptions.push(freeOption)
                }
            })
        }
        orderMatchedSiblings(this.filteredOptions) // coport: Preserve hardware driver preference, including recents.
        this.selectedIndex = Math.max(0, this.selectedIndex)
        this.selectedIndex = Math.min(this.filteredOptions.length - 1, this.selectedIndex)
    }

    filterMatches (option: SelectorOption<T>, terms: string[]): boolean {
        const content = (option.group ?? '') + option.name + (option.description ?? '')
        return terms.every(term => content.toLowerCase().includes(term))
    }

    getOptionText (option: SelectorOption<T>): string {
        if (option.freeInputPattern) {
            return option.freeInputPattern.replace('%s', this.filter)
        }
        return option.name
    }

    selectOption (option: SelectorOption<T>): void {
        this.modalInstance.close(option.result)
        setTimeout(() => option.callback?.(this.filter))
    }

    canEditSelected (): boolean {
        const current = this.filteredOptions[this.selectedIndex] as SelectorOption<T> | undefined
        return !this.filter && !!current?.freeInputEquivalent && this.options.some(x => x.freeInputPattern)
    }

    close (): void {
        this.modalInstance.dismiss()
    }

    private optionIdentity (option: SelectorOption<T>): string {
        return option.key ?? `${option.group ?? ''}\0${option.name}`
    }
}
