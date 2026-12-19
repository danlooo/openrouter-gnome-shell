// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const ENDPOINT = 'https://openrouter.ai/api/v1/analytics/query';
const USER_AGENT = 'gnome-shell-openrouter-usage/1.0';

// The Analytics API exposes `tokens_total`; older/limited keys may only allow
// the prompt/completion breakdown, so fall back to those metrics on a 400.
const METRIC_SETS = [
    ['tokens_total', 'tokens_prompt', 'tokens_completion', 'request_count', 'total_usage'],
    ['tokens_prompt', 'tokens_completion', 'request_count', 'total_usage'],
    ['tokens_prompt', 'tokens_completion'],
];

export class OpenRouterError extends Error {
    constructor(message, status = 0) {
        super(message);
        this.name = 'OpenRouterError';
        this.status = status;
    }
}

function toNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}

// The analytics API expects second-precision UTC timestamps.
function apiTime(date) {
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export class OpenRouterClient {
    constructor(apiKey) {
        this._apiKey = apiKey;
        this._session = new Soup.Session({
            user_agent: USER_AGENT,
            timeout: 30,
        });
    }

    destroy() {
        this._session?.abort();
        this._session = null;
    }

    async fetchRange(start, end) {
        if (!this._apiKey)
            throw new OpenRouterError('No management API key configured');

        let lastError = null;
        for (const metrics of METRIC_SETS) {
            try {
                const row = await this._query(metrics, start, end);
                return this._normalize(row);
            } catch (error) {
                lastError = error;
                // Retry a narrower metric set on a bad-request response, unless
                // the request itself (time range) is the problem.
                if (!(error instanceof OpenRouterError) || error.status !== 400 ||
                    /time_range|timestamp|date|granularity/i.test(error.message))
                    throw error;
            }
        }

        throw lastError;
    }

    // Returns one normalized sample per time bucket for the chart.
    async fetchSeries(start, end, granularity) {
        if (!this._apiKey)
            throw new OpenRouterError('No management API key configured');

        let lastError = null;
        for (const metrics of METRIC_SETS) {
            try {
                const {rows, truncated} = await this._query(metrics, start, end, granularity);
                return this._normalizeSeries(rows, granularity, truncated);
            } catch (error) {
                lastError = error;
                if (!(error instanceof OpenRouterError) || error.status !== 400 ||
                    /time_range|timestamp|date|granularity/i.test(error.message))
                    throw error;
            }
        }

        throw lastError;
    }

    async _query(metrics, start, end, granularity = null) {
        const body = JSON.stringify({
            metrics,
            time_range: {
                start: apiTime(start),
                end: apiTime(end),
            },
            ...(granularity ? {granularity} : {}),
        });

        const message = Soup.Message.new('POST', ENDPOINT);
        message.request_headers.append('Authorization', `Bearer ${this._apiKey}`);
        message.request_headers.append('Accept', 'application/json');
        message.set_request_body_from_bytes(
            'application/json',
            new GLib.Bytes(new TextEncoder().encode(body)));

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
        let payload = null;
        try {
            payload = text ? JSON.parse(text) : null;
        } catch {
            payload = null;
        }

        const status = message.statusCode;
        if (status !== 200) {
            const detail = payload?.error?.message ?? `HTTP ${status}`;
            if (status === 401)
                throw new OpenRouterError(`Invalid management API key: ${detail}`, status);
            if (status === 403)
                throw new OpenRouterError(`Management key required: ${detail}`, status);
            if (status === 429)
                throw new OpenRouterError('OpenRouter rate limit reached', status);
            throw new OpenRouterError(detail, status);
        }

        const rows = payload?.data?.data;
        if (!Array.isArray(rows))
            throw new OpenRouterError('Unexpected response from OpenRouter');

        const truncated = payload?.data?.metadata?.truncated === true;
        if (granularity)
            return {rows, truncated};

        // A plain aggregate query normally returns one row, but sum anyway so
        // that an unexpectedly bucketed response still yields a correct total.
        const row = {};
        const sumKeys = [
            'tokens_total', 'tokens_prompt', 'tokens_completion',
            'request_count', 'total_usage',
        ];
        for (const entry of rows) {
            if (!entry)
                continue;
            for (const key of sumKeys) {
                if (entry[key] === undefined)
                    continue;
                row[key] = (Number(row[key]) || 0) + (Number(entry[key]) || 0);
            }
        }

        return {row, truncated};
    }

    _normalizeSeries(rows, granularity, truncated) {
        const keys = [`date__${granularity}`, `created_at__${granularity}`];
        const points = [];

        for (const entry of rows) {
            if (!entry)
                continue;
            const key = keys.find(name => entry[name] !== undefined);
            if (!key)
                continue;
            const time = Date.parse(entry[key]);
            if (!Number.isFinite(time))
                continue;

            const {truncated: _ignored, ...values} = this._normalize({row: entry});
            points.push({time, ...values});
        }

        points.sort((a, b) => a.time - b.time);
        return {points, truncated};
    }

    _normalize({row, truncated}) {
        const input = toNumber(row.tokens_prompt);
        const output = toNumber(row.tokens_completion);
        let total = toNumber(row.tokens_total);
        if (!total)
            total = input + output;

        return {
            total,
            input,
            output,
            requests: toNumber(row.request_count),
            cost: toNumber(row.total_usage),
            hasRequests: row.request_count !== undefined,
            hasCost: row.total_usage !== undefined,
            truncated,
        };
    }
}
