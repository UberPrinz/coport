import { Injectable, Pipe, PipeTransform } from '@angular/core'
import { formatDate, registerLocaleData } from '@angular/common'
import { TranslateService, MissingTranslationHandler } from '@ngx-translate/core'
import { TranslateMessageFormatCompiler } from 'ngx-translate-messageformat-compiler'

import localeENUS from '@angular/common/locales/en'
import localeZH from '@angular/common/locales/zh'
import { Observable, Subject } from 'rxjs'
import { distinctUntilChanged } from 'rxjs/operators'
import { ConfigService } from './config.service'
import { LogService, Logger } from './log.service'
import { COPORT_LANGUAGES, isCoportLanguage, resolveCoportLanguage } from '../utils/coportLocale'

registerLocaleData(localeENUS)
registerLocaleData(localeZH)

function flattenMessageFormatTranslation (po: any) {
    const translation = {}
    po = po.translations['']
    for (const k of Object.keys(po)) {
        translation[k] = po[k].msgstr[0] || k
    }
    return translation
}

export class CustomMissingTranslationHandler extends MissingTranslationHandler {
    compiler = new TranslateMessageFormatCompiler()

    // eslint-disable-next-line @typescript-eslint/ban-types
    handle (params: { key: string, translateService: TranslateService, interpolateParams?: Object }): any {
        const v = this.compiler.compile(params.key, params.translateService.currentLang)
        if (typeof v === 'string') {
            return v
        }
        return v(params.interpolateParams)
    }
}

@Injectable({ providedIn: 'root' })
export class LocaleService {
    private logger: Logger

    static allLanguages = COPORT_LANGUAGES

    get localeChanged$ (): Observable<string> {
        return this.localeChanged.pipe(distinctUntilChanged())
    }

    private locale = 'en-US'
    private localeChanged = new Subject<string>()

    constructor (
        private config: ConfigService,
        private translate: TranslateService,
        log: LogService,
    ) {
        this.patchTranslateService(translate)
        this.logger = log.create('translate')
        config.changed$.subscribe(() => {
            this.refresh()
        })
        config.ready$.subscribe(() => {
            this.refresh()
        })
    }

    private patchTranslateService (translate: TranslateService) {
        translate['_defaultTranslation'] = null
        const oldGetParsedResult = translate.getParsedResult.bind(translate)

        // eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types
        translate.getParsedResult = function (translations: any, key: any, interpolateParams?: any): any {
            if (!this._defaultTranslation) {
                const po = require('../../../locale/en-US.po')
                this._defaultTranslation = flattenMessageFormatTranslation(po)
            }
            this.translations[this.defaultLang][key] ??= this.compiler.compile(
                this._defaultTranslation[key] || key,
                this.defaultLang,
            )
            return oldGetParsedResult(translations, key, interpolateParams ?? {})
        }.bind(translate)
    }

    refresh (): void {
        const configured: string | null = this.config.store.language ?? null
        const navigatorLanguages = Array.isArray(navigator.languages) ? navigator.languages : []
        const resolved = resolveCoportLanguage(configured, navigatorLanguages)
        const logLine = `[coport-locale] configured=${configured ?? 'null'} navigator=${JSON.stringify(navigatorLanguages.slice(0, 3))} resolved=${resolved.code} reason=${resolved.reason}`
        if (resolved.reason === 'fallback') {
            this.logger.warn(logLine)
        } else {
            this.logger.debug(logLine)
        }
        this.setLocale(resolved.code)
    }

    async setLocale (lang: string): Promise<void> {
        const safeLang = isCoportLanguage(lang) ? lang : 'en-US'
        if (safeLang !== lang) {
            this.logger.warn(`[coport-locale] configured=${lang} navigator=[] resolved=en-US reason=fallback`)
        }
        if (!this.translate.langs.includes(safeLang)) {
            this.translate.addLangs([safeLang])

            const po = safeLang === 'zh-CN'
                ? require('../../../locale/zh-CN.po')
                : require('../../../locale/en-US.po')
            const translation = flattenMessageFormatTranslation(po)
            this.translate.setTranslation(safeLang, translation)
        }

        this.translate.setDefaultLang(safeLang)

        this.locale = safeLang
        this.localeChanged.next(safeLang)
        this.logger.debug('Setting language to', safeLang)
    }

    getLocale (): string {
        return this.locale
    }
}

@Pipe({
    name: 'tabbyDate',
})
export class TabbyFormatedDatePipe implements PipeTransform {

    constructor (private locale: LocaleService) {}

    transform (date: string): string {
        return formatDate(date, 'medium', this.locale.getLocale())
    }
}
