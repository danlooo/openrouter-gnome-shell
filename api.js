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

    async fetchToday(useLocalDay) {
        if (!this._apiKey)
            throw new OpenRouterError('No management API key configured');

        const now = new Date();
        const start = useLocalDay
            ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
            : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

        let lastError = null;
        for (const metrics of METRIC_SETS) {
            try {
                const row = await this._query(metrics, start, now);
                return this._normalize(row);
            } catch (error) {
                lastError = error;
                // Retry a narrower metric set on a bad-request response, unless
                // the request itself (time range) is the problem.
                if (!(error instanceof OpenRouterError) || error.status !== 400 ||
                    /time_range|timestamp|date/i.test(error.message))
                    throw error;
            }
        }

        throw lastError;
    }

    async _query(metrics, start, end) {
        const body = JSON.stringify({
            metrics,
            time_range: {
                start: start.toISOString(),
                end: end.toISOString(),
            },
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

        return {
            row,
            truncated: payload?.data?.metadata?.truncated === true,
        };
    }

    _normalize({row, truncated}) {
        const prompt = toNumber(row.tokens_prompt);
        const completion = toNumber(row.tokens_completion);
        let total = toNumber(row.tokens_total);
        if (!total)
            total = prompt + completion;

        return {
            total,
            prompt,
            completion,
            requests: toNumber(row.request_count),
            cost: toNumber(row.total_usage),
            hasRequests: row.request_count !== undefined,
            hasCost: row.total_usage !== undefined,
            truncated,
        };
    }
}
