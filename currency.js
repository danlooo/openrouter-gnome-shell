// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

// OpenRouter reports costs in USD. The local currency is derived from the
// GNOME region setting or the locale, and rates are fetched from a free,
// keyless API that publishes daily USD-based rates.
const RATE_URL = 'https://open.er-api.com/v6/latest/USD';
const RATE_TTL_MS = 6 * 60 * 60 * 1000;
const RATE_ERROR_TTL_MS = 10 * 60 * 1000;

const REGION_CURRENCY_PAIRS = `
AE AED, AF AFN, AL ALL, AM AMD, AO AOA, AR ARS, AT EUR, AU AUD, AZ AZN,
BA BAM, BB BBD, BD BDT, BE EUR, BF XOF, BG BGN, BH BHD, BI BIF, BJ XOF,
BL EUR, BM BMD, BN BND, BO BOB, BQ USD, BR BRL, BS BSD, BT BTN, BW BWP,
BY BYN, BZ BZD, CA CAD, CD CDF, CF XAF, CG XAF, CH CHF, CI XOF, CL CLP,
CM XAF, CN CNY, CO COP, CR CRC, CU CUP, CV CVE, CY EUR, CZ CZK, DE EUR,
DJ DJF, DK DKK, DO DOP, DZ DZD, EC USD, EE EUR, EG EGP, ER ERN, ES EUR,
ET ETB, FI EUR, FJ FJD, FM USD, FO DKK, FR EUR, GA XAF, GB GBP, GD XCD,
GE GEL, GF EUR, GH GHS, GL DKK, GM GMD, GN GNF, GP EUR, GQ XAF, GR EUR,
GT GTQ, GU USD, GW XOF, GY GYD, HK HKD, HN HNL, HR EUR, HT HTG, HU HUF,
ID IDR, IE EUR, IL ILS, IN INR, IQ IQD, IR IRR, IS ISK, IT EUR, JM JMD,
JO JOD, JP JPY, KE KES, KG KGS, KH KHR, KM KMF, KN XCD, KP KPW, KR KRW,
KW KWD, KY KYD, KZ KZT, LA LAK, LB LBP, LC XCD, LI CHF, LK LKR, LR LRD,
LS LSL, LT EUR, LU EUR, LV EUR, LY LYD, MA MAD, MC EUR, MD MDL, ME EUR,
MF EUR, MG MGA, MH USD, MK MKD, ML XOF, MM MMK, MN MNT, MO MOP, MP USD,
MQ EUR, MR MRU, MT EUR, MU MUR, MV MVR, MW MWK, MX MXN, MY MYR, MZ MZN,
NA NAD, NC XPF, NE XOF, NG NGN, NI NIO, NL EUR, NO NOK, NP NPR, NZ NZD,
OM OMR, PA PAB, PE PEN, PF XPF, PG PGK, PH PHP, PK PKR, PL PLN, PM EUR,
PR USD, PS ILS, PT EUR, PW USD, PY PYG, QA QAR, RE EUR, RO RON, RS RSD,
RU RUB, RW RWF, SA SAR, SB SBD, SC SCR, SD SDG, SE SEK, SG SGD, SI EUR,
SK EUR, SL SLL, SM EUR, SN XOF, SO SOS, SR SRD, SS SSP, ST STN, SV USD,
SY SYP, SZ SZL, TD XAF, TG XOF, TH THB, TJ TJS, TL USD, TM TMT, TN TND,
TO TOP, TR TRY, TT TTD, TV AUD, TW TWD, TZ TZS, UA UAH, UG UGX, US USD,
UY UYU, UZ UZS, VA EUR, VC XCD, VE VES, VI USD, VN VND, VU VUV, WF XPF,
WS WST, XK EUR, YE YER, YT EUR, ZA ZAR, ZM ZMW, ZW ZWL
`;

const REGION_CURRENCIES = new Map(
    REGION_CURRENCY_PAIRS
        .split(',')
        .map(entry => entry.trim().split(/\s+/))
        .filter(([region, currency]) => region && currency));

export const CURRENCIES = [...new Set(REGION_CURRENCIES.values())].sort();

let detectedCurrency = null;

function regionFromName(name) {
    if (!name)
        return null;
    const match = /[_-]([A-Za-z]{2})(?:[.@]|$)/.exec(name);
    return match ? match[1].toUpperCase() : null;
}

// Uses the GNOME region setting first, then the locale, so that a German
// desktop with an English locale still defaults to EUR.
export function detectLocalCurrency() {
    if (detectedCurrency)
        return detectedCurrency;

    const names = [];
    try {
        const settings = new Gio.Settings({schema_id: 'org.gnome.system.locale'});
        names.push(settings.get_string('region'));
    } catch {
        // The locale schema is missing on non-GNOME-ish systems.
    }
    try {
        names.push(...GLib.get_language_names());
    } catch {
        // Locale lookup failed; fall back to Intl below.
    }
    try {
        names.push(Intl.NumberFormat().resolvedOptions().locale);
    } catch {
        // No Intl; keep the default.
    }

    for (const name of names) {
        const currency = REGION_CURRENCIES.get(regionFromName(name));
        if (currency) {
            detectedCurrency = currency;
            return currency;
        }
    }

    detectedCurrency = 'USD';
    return detectedCurrency;
}

export function currencyName(code) {
    try {
        return new Intl.DisplayNames(undefined, {type: 'currency'}).of(code);
    } catch {
        return code;
    }
}

const formatters = new Map();

export function formatMoney(value, currency = 'USD') {
    let formatter = formatters.get(currency);
    if (!formatter) {
        try {
            formatter = new Intl.NumberFormat(undefined, {
                style: 'currency',
                currency,
            });
        } catch {
            formatter = new Intl.NumberFormat(undefined, {
                style: 'currency',
                currency: 'USD',
            });
        }
        formatters.set(currency, formatter);
    }
    return formatter.format(Math.max(0, value));
}

let rateCache = null;
let rateErrorAt = 0;

export class ExchangeRates {
    constructor() {
        this._session = new Soup.Session({
            user_agent: 'gnome-shell-openrouter-usage/1.0',
            timeout: 15,
        });
        this._pending = null;
    }

    destroy() {
        this._session?.abort();
        this._session = null;
        this._pending = null;
    }

    // Resolves to the factor to multiply a USD amount by, or null when rates
    // are unavailable. Failures are cached briefly to avoid hammering the API.
    async getRate(currency) {
        if (!currency || currency === 'USD')
            return 1;

        const now = Date.now();
        if (rateCache && now - rateCache.fetchedAt < RATE_TTL_MS)
            return rateCache.rates[currency] ?? null;
        if (rateErrorAt && now - rateErrorAt < RATE_ERROR_TTL_MS)
            return null;

        try {
            if (!this._pending)
                this._pending = this._fetch().finally(() => {
                    this._pending = null;
                });
            const rates = await this._pending;
            rateCache = {rates, fetchedAt: Date.now()};
            rateErrorAt = 0;
            return rates[currency] ?? null;
        } catch {
            rateErrorAt = Date.now();
            return null;
        }
    }

    async _fetch() {
        const message = Soup.Message.new('GET', RATE_URL);
        message.request_headers.append('Accept', 'application/json');

        const bytes = await new Promise((resolve, reject) => {
            this._session.send_and_read_async(
                message, GLib.PRIORITY_DEFAULT, null,
                (session, result) => {
                    try {
                        resolve(session.send_and_read_finish(result));
                    } catch (error) {
                        reject(error);
                    }
                });
        });

        const text = new TextDecoder().decode(bytes?.get_data() ?? new Uint8Array());
        const payload = text ? JSON.parse(text) : null;
        if (payload?.result !== 'success' || !payload.rates)
            throw new Error('Unexpected exchange rate response');
        return payload.rates;
    }
}
