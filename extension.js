// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {OpenRouterClient, OpenRouterError} from './api.js';
import {detectLocalCurrency, ExchangeRates, formatMoney} from './currency.js';
import {lookupSecret} from './keyring.js';
import {PERIODS, periodRange, startOfDay} from './periods.js';

const ACTIVITY_URL = 'https://openrouter.ai/activity';
const RATE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const numberFormat = new Intl.NumberFormat();
const timeFormat = new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
});

// Rows of the menu summary table.
const TABLE_PERIODS = [
    {key: 'today', title: 'Today'},
    {key: 'month', title: 'This month'},
    {key: 'year', title: 'This year'},
];

function trimDecimal(value) {
    const text = value >= 100 ? Math.round(value).toString() : value.toFixed(1);
    return text.endsWith('.0') ? text.slice(0, -2) : text;
}

function formatCompact(value) {
    const number = Math.max(0, Math.round(value));
    if (number < 1000)
        return String(number);
    if (number < 1_000_000)
        return `${trimDecimal(number / 1000)}k`;
    if (number < 1_000_000_000)
        return `${trimDecimal(number / 1_000_000)}M`;
    return `${trimDecimal(number / 1_000_000_000)}B`;
}

function formatFull(value) {
    return numberFormat.format(Math.round(value));
}

export default class OpenRouterUsageExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._client = null;
        this._clientKey = null;
        this._requestSeq = 0;
        this._inFlight = false;
        this._loading = false;
        this._apiKey = '';
        this._keyLoaded = false;
        this._keyLoadSeq = 0;
        this._keyringError = null;
        this._last = null;
        this._lastPeriodKey = null;
        this._lastUpdated = null;
        this._error = null;
        this._table = {};
        this._tableRows = null;
        this._tableDayKey = null;
        this._tableInFlight = false;
        this._tableLoading = false;
        this._tableSeq = 0;
        this._currency = null;
        this._rate = null;
        this._ratePending = false;
        this._rateError = null;
        this._rateFetchedAt = 0;
        this._rateSeq = 0;
        this._rates = null;
        this._timeoutId = 0;
        this._destroyed = false;
        this._settingsIds = [];

        this._buildIndicator();
        this._connectSettings();
        this._rates = new ExchangeRates();
        this._resolveCurrency();
        this._loadRate();
        this._loadKey();
    }

    disable() {
        this._destroyed = true;
        this._clearTimeout();
        this._requestSeq++;
        this._keyLoadSeq++;
        this._tableSeq++;
        this._rateSeq++;
        this._inFlight = false;
        this._tableInFlight = false;

        for (const id of this._settingsIds)
            this._settings.disconnect(id);
        this._settingsIds = [];

        this._rates?.destroy();
        this._rates = null;

        this._client?.destroy();
        this._client = null;
        this._clientKey = null;

        this._button?.destroy();
        this._button = null;
        this._label = null;
        this._icon = null;
        this._updatedLabel = null;
        this._menuItems = null;
        this._detailRows = null;
        this._tableRows = null;
        this._table = {};
        this._settings = null;
    }

    _buildIndicator() {
        this._button = new PanelMenu.Button(0.5, 'OpenRouter usage', false);

        const box = new St.BoxLayout({
            style_class: 'panel-status-menu-box openrouter-usage-box',
        });

        const iconPath = this.dir.get_child('icons')
            .get_child('openrouter-symbolic.svg').get_path();
        this._icon = new St.Icon({
            gicon: Gio.icon_new_for_string(iconPath),
            style_class: 'system-status-icon',
        });

        this._label = new St.Label({
            text: 'OpenRouter',
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'openrouter-usage-label',
            style: 'padding-left: 4px;',
        });

        box.add_child(this._icon);
        box.add_child(this._label);
        this._button.add_child(box);

        this._buildMenu();
        Main.panel.addToStatusArea(this.uuid, this._button, 0, 'right');
    }

    _buildMenu() {
        const menu = this._button.menu;
        this._menuItems = {};

        const addInfo = (key, text) => {
            const item = new PopupMenu.PopupMenuItem(text, {reactive: false});
            menu.addMenuItem(item);
            this._menuItems[key] = item;
            return item;
        };
        const addAction = (key, text, callback) => {
            const item = new PopupMenu.PopupMenuItem(text);
            item.connect('activate', callback);
            menu.addMenuItem(item);
            this._menuItems[key] = item;
            return item;
        };

        addInfo('header', 'OpenRouter usage');
        addInfo('status', 'Total: —');

        const details = this._createDetailsTable();
        menu.addMenuItem(details);
        this._menuItems.details = details;

        const table = this._createTable();
        menu.addMenuItem(table);
        this._menuItems.table = table;

        const updated = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });
        this._updatedLabel = new St.Label({
            text: '',
            style_class: 'openrouter-updated',
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        updated.add_child(this._updatedLabel);
        updated.visible = false;
        menu.addMenuItem(updated);
        this._menuItems.updated = updated;

        addInfo('error', 'Error: —');

        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        addAction('refresh', 'Refresh now', () => this._refresh());
        addAction('activity', 'Open OpenRouter activity', () => {
            Gio.AppInfo.launch_default_for_uri(ACTIVITY_URL, null);
        });
        addAction('preferences', 'Preferences', () => this.openPreferences());
    }

    _createDetailsTable() {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        const grid = new Clutter.GridLayout({
            column_spacing: 16,
            row_spacing: 4,
        });
        const box = new St.Widget({layout_manager: grid, x_expand: true});

        const addCell = (text, column, row, styleClass) => {
            const label = new St.Label({
                text,
                style_class: styleClass,
                x_expand: column > 0,
                x_align: column === 0 ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
            });
            grid.attach(label, column, row, 1, 1);
            return label;
        };

        const addRow = (key, title, row) => {
            const label = addCell(title, 0, row, 'openrouter-table-label');
            const value = addCell('—', 1, row, 'openrouter-table-value');
            return {label, value};
        };

        this._detailRows = {
            total: addRow('total', 'Total tokens', 0),
            input: addRow('input', 'Input tokens', 1),
            output: addRow('output', 'Output tokens', 2),
            requests: addRow('requests', 'Requests', 3),
            cost: addRow('cost', 'Cost', 4),
        };

        item.add_child(box);
        return item;
    }

    _createTable() {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        const grid = new Clutter.GridLayout({
            column_spacing: 16,
            row_spacing: 4,
        });
        const box = new St.Widget({layout_manager: grid, x_expand: true});

        const addCell = (text, column, row, styleClass) => {
            const label = new St.Label({
                text,
                style_class: styleClass,
                x_expand: column > 0,
                x_align: column === 0 ? Clutter.ActorAlign.START : Clutter.ActorAlign.END,
            });
            grid.attach(label, column, row, 1, 1);
            return label;
        };

        addCell('', 0, 0, 'openrouter-table-header');
        addCell('Tokens', 1, 0, 'openrouter-table-header');
        addCell('Cost', 2, 0, 'openrouter-table-header');

        this._tableRows = TABLE_PERIODS.map((period, index) => {
            const row = index + 1;
            addCell(period.title, 0, row, 'openrouter-table-label');
            return {
                key: period.key,
                tokens: addCell('—', 1, row, 'openrouter-table-value'),
                cost: addCell('—', 2, row, 'openrouter-table-value'),
            };
        });

        item.add_child(box);
        return item;
    }

    _connectSettings() {
        this._settingsIds.push(
            this._settings.connect('changed', (_settings, key) => this._onSettingChanged(key)));
    }

    _onSettingChanged(key) {
        switch (key) {
        case 'key-revision':
            this._loadKey();
            break;
        case 'refresh-interval':
            this._schedule();
            this._refresh();
            break;
        case 'currency':
            this._resolveCurrency();
            this._loadRate();
            this._updateDisplay();
            break;
        case 'show-icon':
        case 'compact':
        case 'metric':
            this._updateDisplay();
            break;
        default:
            // period, day-boundary: discard cached data and refetch immediately.
            this._resetPeriod();
            break;
        }
    }

    _isLocalDay() {
        return this._settings.get_string('day-boundary') === 'local';
    }

    _resolveCurrency() {
        if (!this._settings)
            return;

        const value = this._settings.get_string('currency');
        const currency = !value || value === 'auto' ? detectLocalCurrency() : value;
        if (currency === this._currency)
            return;

        this._rateSeq++;
        this._currency = currency;
        this._rate = currency === 'USD' ? 1 : null;
        this._rateFetchedAt = currency === 'USD' ? Date.now() : 0;
        this._ratePending = currency !== 'USD';
        this._rateError = null;
    }

    async _loadRate() {
        const currency = this._currency;
        if (!currency || currency === 'USD' || this._rate)
            return;

        const seq = ++this._rateSeq;
        this._ratePending = true;
        const rate = await this._rates.getRate(currency);
        if (this._destroyed || seq !== this._rateSeq)
            return;

        this._ratePending = false;
        this._rate = rate;
        this._rateFetchedAt = rate == null ? 0 : Date.now();
        this._rateError = rate == null
            ? `No exchange rate for ${currency}; showing US dollars`
            : null;
        this._updateDisplay();
    }

    _formatCost(value) {
        if (this._ratePending)
            return '…';
        if (!this._rate)
            return formatMoney(value, 'USD');
        return formatMoney(value * this._rate, this._currency);
    }

    _period() {
        const value = this._settings.get_string('period');
        return PERIODS[value] ? value : 'today';
    }

    _periodTitle() {
        return PERIODS[this._period()].title;
    }

    _periodKey() {
        // Rolling sub-day ranges start at the current minute, so anchor the
        // cache key to the day instead of the range start.
        const day = startOfDay(new Date(), this._isLocalDay()).toISOString();
        return `${this._period()}:${day}`;
    }

    _resetPeriod() {
        this._abortRequest();
        this._last = null;
        this._lastPeriodKey = null;
        this._error = null;
        this._table = {};
        this._refresh();
    }

    _currentData() {
        if (!this._last || this._lastPeriodKey !== this._periodKey())
            return null;
        return this._last;
    }

    async _loadKey() {
        if (this._destroyed || !this._settings)
            return;

        const seq = ++this._keyLoadSeq;
        this._clearTimeout();
        this._abortRequest();
        this._keyLoaded = false;
        this._keyringError = null;
        this._apiKey = '';
        this._last = null;
        this._lastPeriodKey = null;
        this._lastUpdated = null;
        this._error = null;
        this._table = {};
        this._updateDisplay();

        let key = '';
        try {
            key = await lookupSecret();
        } catch (error) {
            if (seq !== this._keyLoadSeq || this._destroyed)
                return;
            this._keyringError = this._describeError(error);
        }

        if (seq !== this._keyLoadSeq || this._destroyed)
            return;

        this._apiKey = key;
        this._keyLoaded = true;
        this._updateDisplay();
        this._refresh();
    }

    _refresh() {
        if (this._destroyed || !this._settings)
            return;

        this._clearTimeout();
        this._resolveCurrency();
        if (this._currency !== 'USD' && this._rate &&
            Date.now() - this._rateFetchedAt > RATE_MAX_AGE_MS)
            this._rate = null;
        this._loadRate();

        if (!this._keyLoaded) {
            this._updateDisplay();
            return;
        }

        const apiKey = this._apiKey;
        if (!apiKey) {
            this._abortRequest();
            this._last = null;
            this._lastPeriodKey = null;
            this._lastUpdated = null;
            this._error = null;
            this._table = {};
            this._updateDisplay();
            this._schedule();
            return;
        }

        if (!this._client || this._clientKey !== apiKey) {
            this._client?.destroy();
            this._client = new OpenRouterClient(apiKey);
            this._clientKey = apiKey;
        }

        this._refreshTable();

        if (this._inFlight)
            return;

        const seq = ++this._requestSeq;
        const periodKey = this._periodKey();
        const {start, end} = periodRange(this._period(), this._isLocalDay());
        this._inFlight = true;
        this._loading = true;
        this._error = null;
        this._updateDisplay();

        this._client.fetchRange(start, end)
            .then(data => {
                if (this._destroyed || seq !== this._requestSeq)
                    return;
                this._last = data;
                this._lastPeriodKey = periodKey;
                this._lastUpdated = new Date();
                this._error = null;
            })
            .catch(error => {
                if (this._destroyed || seq !== this._requestSeq)
                    return;
                this._error = this._describeError(error);
            })
            .finally(() => {
                if (this._destroyed || seq !== this._requestSeq)
                    return;
                this._inFlight = false;
                this._loading = false;
                this._updateDisplay();
                this._schedule();
            });
    }

    _abortRequest() {
        this._requestSeq++;
        this._tableSeq++;
        this._inFlight = false;
        this._loading = false;
        this._tableInFlight = false;
        this._tableLoading = false;
        this._client?.destroy();
        this._client = null;
        this._clientKey = null;
    }

    _refreshTable() {
        if (this._destroyed || !this._settings || !this._client)
            return;
        if (!this._keyLoaded || !this._apiKey || this._tableInFlight)
            return;

        const seq = ++this._tableSeq;
        const local = this._isLocalDay();
        const now = new Date();
        let pending = TABLE_PERIODS.length;

        const dayKey = startOfDay(now, local).toISOString();
        if (dayKey !== this._tableDayKey) {
            this._table = {};
            this._tableDayKey = dayKey;
        }

        this._tableInFlight = true;
        this._tableLoading = true;

        const settle = () => {
            if (this._destroyed || seq !== this._tableSeq)
                return;
            if (--pending > 0) {
                this._updateDisplay();
                return;
            }
            this._tableInFlight = false;
            this._tableLoading = false;
            this._updateDisplay();
        };

        for (const period of TABLE_PERIODS) {
            const {start, end} = periodRange(period.key, local, now);
            this._client.fetchRange(start, end)
                .then(data => {
                    if (this._destroyed || seq !== this._tableSeq)
                        return;
                    this._table[period.key] = {data, error: null};
                })
                .catch(error => {
                    if (this._destroyed || seq !== this._tableSeq)
                        return;
                    this._table[period.key] = {
                        data: null,
                        error: this._describeError(error),
                    };
                })
                .finally(settle);
        }

        this._updateDisplay();
    }

    _describeError(error) {
        let message;
        if (error instanceof OpenRouterError)
            message = error.message;
        else if (error?.message)
            message = error.message;
        else
            message = String(error);

        message = message.replace(/\s+/g, ' ').trim();
        return message.length > 160 ? `${message.slice(0, 157)}…` : message;
    }

    _clearTimeout() {
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
    }

    _schedule() {
        this._clearTimeout();
        if (this._destroyed || !this._settings)
            return;

        const now = new Date();
        const local = this._isLocalDay();
        const nextMidnight = local
            ? new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1)
            : new Date(Date.UTC(
                now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 1));

        const intervalMs = Math.max(1, this._settings.get_uint('refresh-interval')) * 60 * 1000;
        const delay = Math.max(1000, Math.min(intervalMs, nextMidnight.getTime() - now.getTime()));

        this._timeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT, Math.round(delay), () => {
                this._timeoutId = 0;
                this._refresh();
                return GLib.SOURCE_REMOVE;
            });
    }

    _updateDisplay() {
        if (this._destroyed || !this._settings || !this._label)
            return;

        const apiKey = this._apiKey;
        const data = this._currentData();
        const boundary = this._isLocalDay() ? 'local time' : 'UTC';
        const header = `OpenRouter usage ${this._periodTitle()} (${boundary})`;
        let label;

        if (!this._keyLoaded) {
            label = '…';
        } else if (this._keyringError) {
            label = '—';
        } else if (!apiKey) {
            label = 'OpenRouter';
        } else if (data) {
            label = this._formatMetric(data);
        } else if (this._loading) {
            label = '…';
        } else {
            label = '—';
        }

        this._label.text = label;
        this._icon.visible = this._settings.get_boolean('show-icon');

        const tooltip = this._tooltipText(apiKey, data, header);
        if (typeof this._button.set_tooltip_text === 'function')
            this._button.set_tooltip_text(tooltip);

        this._updateMenu(apiKey, data, header);
    }

    _formatMetric(data) {
        const compact = this._settings.get_boolean('compact');

        switch (this._settings.get_string('metric')) {
        case 'cost':
            return data.hasCost ? this._formatCost(data.cost) : '—';
        case 'requests':
            if (!data.hasRequests)
                return '—';
            return compact
                ? `${formatCompact(data.requests)} req`
                : `${formatFull(data.requests)} requests`;
        case 'input-output': {
            const format = compact ? formatCompact : formatFull;
            return `${format(data.input)}|${format(data.output)} tok`;
        }
        case 'tokens':
        default:
            return compact
                ? `${formatCompact(data.total)} tok`
                : `${formatFull(data.total)} tokens`;
        }
    }

    _tooltipText(apiKey, data, header) {
        const lines = [header];

        if (!this._keyLoaded) {
            lines.push('', 'Loading key from GNOME Keyring…');
            return lines.join('\n');
        }

        if (this._keyringError) {
            lines.push('', `GNOME Keyring error: ${this._keyringError}`);
            return lines.join('\n');
        }

        if (!apiKey) {
            lines.push('', 'Add a management API key in Preferences.');
            return lines.join('\n');
        }

        if (data) {
            const format = this._settings.get_boolean('compact') ? formatCompact : formatFull;
            lines.push(`Total: ${format(data.total)} tokens`);
            lines.push(`Input: ${format(data.input)}`);
            lines.push(`Output: ${format(data.output)}`);
            if (data.hasRequests)
                lines.push(`Requests: ${format(data.requests)}`);
            if (data.hasCost)
                lines.push(`Cost: ${this._formatCost(data.cost)}`);
            if (data.truncated)
                lines.push('Warning: results were truncated');
            if (this._lastUpdated)
                lines.push(`Updated: ${timeFormat.format(this._lastUpdated)}`);
        } else if (this._loading) {
            lines.push('', 'Loading…');
        } else {
            lines.push('', 'No data for this period yet.');
        }

        if (this._error)
            lines.push('', `Error: ${this._error}`);
        if (this._rateError && data?.hasCost)
            lines.push('', this._rateError);

        return lines.join('\n');
    }

    _updateMenu(apiKey, data, header) {
        const items = this._menuItems;
        if (!items)
            return;

        items.header.label.text = header;

        const errorText = this._keyringError
            ? `GNOME Keyring: ${this._keyringError}`
            : this._error;
        items.error.visible = Boolean(errorText);
        items.error.label.text = `Error: ${errorText ?? ''}`;

        const setStatus = text => {
            items.status.visible = Boolean(text);
            items.status.label.text = text ?? '';
        };

        const setUpdated = text => {
            this._updatedLabel.text = text ?? '';
            items.updated.visible = Boolean(text);
        };

        const hideTables = () => {
            items.details.visible = false;
            items.table.visible = false;
            setUpdated('');
        };

        if (!this._keyLoaded) {
            setStatus('Loading key from GNOME Keyring…');
            hideTables();
            items.refresh.setSensitive(false);
            return;
        }

        if (this._keyringError) {
            setStatus('GNOME Keyring unavailable');
            hideTables();
            items.refresh.setSensitive(false);
            return;
        }

        if (!apiKey) {
            setStatus('No management API key configured');
            hideTables();
            items.refresh.setSensitive(false);
            return;
        }

        setStatus(!data && !this._loading ? 'No data for this period yet' : '');
        items.refresh.setSensitive(!this._loading);
        items.details.visible = true;
        items.table.visible = true;
        this._updateDetails(data);
        this._updateTable();

        setUpdated(data && this._lastUpdated
            ? `Updated: ${timeFormat.format(this._lastUpdated)}`
            : '');
    }

    _updateDetails(data) {
        const rows = this._detailRows;
        if (!rows)
            return;

        const format = this._settings.get_boolean('compact') ? formatCompact : formatFull;
        const placeholder = this._loading ? '…' : '—';

        for (const key of ['total', 'input', 'output'])
            rows[key].value.text = data ? format(data[key]) : placeholder;

        rows.requests.value.text = data?.hasRequests ? format(data.requests) : '—';
        rows.cost.value.text = data?.hasCost ? this._formatCost(data.cost) : '—';

        this._setDetailRowVisible(rows.total, true);
        this._setDetailRowVisible(rows.input, true);
        this._setDetailRowVisible(rows.output, true);
        this._setDetailRowVisible(rows.requests, Boolean(data?.hasRequests));
        this._setDetailRowVisible(rows.cost, Boolean(data?.hasCost));
    }

    _setDetailRowVisible(row, visible) {
        row.label.visible = visible;
        row.value.visible = visible;
    }

    _updateTable() {
        if (!this._tableRows)
            return;

        const format = this._settings.get_boolean('compact') ? formatCompact : formatFull;

        for (const row of this._tableRows) {
            const entry = this._table[row.key];
            if (entry?.data) {
                row.tokens.text = format(entry.data.total);
                row.cost.text = entry.data.hasCost ? this._formatCost(entry.data.cost) : '—';
            } else if (this._tableLoading && !entry) {
                row.tokens.text = '…';
                row.cost.text = '…';
            } else {
                row.tokens.text = '—';
                row.cost.text = '—';
            }
        }
    }
}
