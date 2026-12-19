// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {CURRENCIES, currencyName, detectLocalCurrency} from './currency.js';
import {
    clearSecretSync,
    lookupSecretSync,
    storeSecretSync,
} from './keyring.js';

const KEYS_URL = 'https://openrouter.ai/settings/management-keys';

function describeError(error) {
    const message = error?.message ?? String(error);
    return message.replace(/\s+/g, ' ').trim().slice(0, 200);
}

export default class OpenRouterPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const bumpRevision = () => {
            const revision = settings.get_uint('key-revision');
            settings.set_uint('key-revision', revision === 0xffffffff ? 0 : revision + 1);
        };

        const page = new Adw.PreferencesPage({
            title: 'OpenRouter Usage',
            icon_name: 'preferences-system-symbolic',
        });

        const accountGroup = new Adw.PreferencesGroup({
            title: 'Account',
            description: 'A read-only management API key with analytics read access is ' +
                'sufficient; read/write access is not needed. Regular inference keys ' +
                'cannot read usage analytics. The key is stored in GNOME Keyring.',
        });

        let keyringError = '';
        let storedKey = '';
        try {
            storedKey = lookupSecretSync();
        } catch (error) {
            keyringError = describeError(error);
        }

        const keyRow = new Adw.PasswordEntryRow({
            title: 'Management API key',
        });
        keyRow.text = storedKey;
        accountGroup.add(keyRow);

        const storageRow = new Adw.ActionRow({
            title: 'Stored in GNOME Keyring',
            subtitle: 'The key is kept in your login keyring, not in dconf.',
        });
        storageRow.add_prefix(new Gtk.Image({
            icon_name: 'dialog-password-symbolic',
            valign: Gtk.Align.CENTER,
        }));
        accountGroup.add(storageRow);

        const keyringErrorRow = new Adw.ActionRow({
            title: 'GNOME Keyring error',
            visible: Boolean(keyringError),
        });
        keyringErrorRow.subtitle = keyringError;
        keyringErrorRow.add_prefix(new Gtk.Image({
            icon_name: 'dialog-warning-symbolic',
            valign: Gtk.Align.CENTER,
        }));
        accountGroup.add(keyringErrorRow);

        const accessRow = new Adw.ActionRow({
            title: 'Read-only access is sufficient',
            subtitle: 'Choose Read Only when creating the key; read/write is not required.',
        });
        accessRow.add_prefix(new Gtk.Image({
            icon_name: 'dialog-information-symbolic',
            valign: Gtk.Align.CENTER,
        }));
        accountGroup.add(accessRow);

        const helpRow = new Adw.ActionRow({
            title: 'Create a management key',
            subtitle: 'openrouter.ai/settings/management-keys',
            activatable: true,
        });
        helpRow.add_suffix(new Gtk.Image({
            icon_name: 'adw-external-link-symbolic',
            valign: Gtk.Align.CENTER,
        }));
        helpRow.connect('activated', () => {
            Gio.AppInfo.launch_default_for_uri(KEYS_URL, null);
        });
        accountGroup.add(helpRow);

        page.add(accountGroup);

        const displayGroup = new Adw.PreferencesGroup({
            title: 'Panel',
        });

        const metricValues = ['tokens', 'input-output', 'cost', 'requests'];
        const metricRow = new Adw.ComboRow({
            title: 'Panel shows',
            subtitle: 'Which value to display in the top bar',
            model: Gtk.StringList.new(['Total tokens', 'Input/output tokens', 'Cost', 'Requests']),
        });
        metricRow.selected = Math.max(0, metricValues.indexOf(settings.get_string('metric')));
        metricRow.connect('notify::selected', () => {
            settings.set_string('metric', metricValues[metricRow.selected] ?? 'tokens');
        });
        displayGroup.add(metricRow);

        const localCurrency = detectLocalCurrency();
        const currencyValues = ['auto', ...CURRENCIES];
        const currencyModel = Gtk.StringList.new([
            `Local currency (${localCurrency})`,
            ...CURRENCIES.map(code => `${code} — ${currencyName(code)}`),
        ]);
        const currencyRow = new Adw.ComboRow({
            title: 'Cost currency',
            subtitle: `Converted from USD using daily exchange rates. ` +
                `Local currency: ${localCurrency}`,
            model: currencyModel,
            // ComboRow filters on this expression; without it the search
            // entry does nothing, even though it is shown.
            expression: Gtk.PropertyExpression.new(Gtk.StringObject, null, 'string'),
        });
        if (Adw.ComboRow.find_property('enable-search'))
            currencyRow.set_property('enable-search', true);
        if (Adw.ComboRow.find_property('search-match-mode')) {
            currencyRow.set_property('search-match-mode',
                Gtk.StringFilterMatchMode.SUBSTRING);
        }
        currencyRow.selected = Math.max(0,
            currencyValues.indexOf(settings.get_string('currency')));
        currencyRow.connect('notify::selected', () => {
            settings.set_string('currency', currencyValues[currencyRow.selected] ?? 'auto');
        });
        displayGroup.add(currencyRow);

        const iconRow = new Adw.SwitchRow({
            title: 'Show icon',
            subtitle: 'Display the OpenRouter icon next to the token count',
        });
        settings.bind('show-icon', iconRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(iconRow);

        const compactRow = new Adw.SwitchRow({
            title: 'Compact numbers',
            subtitle: 'Show 12.3k instead of 12,345',
        });
        settings.bind('compact', compactRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(compactRow);

        const periodValues = [
            'today', 'yesterday', 'week', 'prevWeek', 'month', 'prevMonth',
            'year', 'prevYear', 'last15m', 'last30m', 'last1h', 'last3h',
            'last24h', 'last48h', 'last7', 'last30', 'last365',
        ];
        const periodRow = new Adw.ComboRow({
            title: 'Reporting period',
            subtitle: 'Time span used for the token totals',
            model: Gtk.StringList.new([
                'Today', 'Yesterday', 'This week', 'Previous week',
                'This month', 'Previous month', 'This year', 'Previous year',
                'Past 15 minutes', 'Past 30 minutes', 'Past 1 hour',
                'Past 3 hours', 'Past 24 hours', 'Past 48 hours',
                'Past 7 days', 'Past 30 days', 'Past 365 days',
            ]),
        });
        periodRow.selected = Math.max(0, periodValues.indexOf(settings.get_string('period')));
        periodRow.connect('notify::selected', () => {
            settings.set_string('period', periodValues[periodRow.selected] ?? 'today');
        });
        displayGroup.add(periodRow);

        const dayModel = Gtk.StringList.new(['Local time', 'UTC']);
        const dayRow = new Adw.ComboRow({
            title: 'Day boundary',
            subtitle: 'Whether period boundaries follow local time or UTC',
            model: dayModel,
        });
        dayRow.selected = settings.get_string('day-boundary') === 'utc' ? 1 : 0;
        dayRow.connect('notify::selected', () => {
            settings.set_string('day-boundary', dayRow.selected === 1 ? 'utc' : 'local');
        });
        displayGroup.add(dayRow);

        const refreshRow = new Adw.SpinRow({
            title: 'Refresh interval',
            subtitle: 'Minutes between updates',
            adjustment: new Gtk.Adjustment({
                lower: 1,
                upper: 120,
                step_increment: 1,
                page_increment: 5,
            }),
        });
        refreshRow.value = settings.get_uint('refresh-interval');
        refreshRow.connect('notify::value', () => {
            settings.set_uint('refresh-interval', Math.round(refreshRow.value));
        });
        displayGroup.add(refreshRow);

        page.add(displayGroup);
        window.add(page);

        // Size the window to its content so every row is visible without scrolling.
        const [, naturalWidth] = page.measure(Gtk.Orientation.HORIZONTAL, -1);
        const width = Math.min(Math.max(Math.round(naturalWidth) + 24, 480), 800);
        const [, naturalHeight] = page.measure(Gtk.Orientation.VERTICAL, width);
        if (naturalHeight > 100)
            window.set_default_size(width, Math.min(Math.round(naturalHeight) + 56, 1000));

        let savedKey = storedKey;
        let keyTimeout = 0;

        const saveKey = () => {
            const value = keyRow.text.trim();
            if (value === savedKey && !keyringError)
                return true;

            try {
                if (value)
                    storeSecretSync(value);
                else
                    clearSecretSync();

                savedKey = value;
                keyringError = '';
                keyringErrorRow.visible = false;
                bumpRevision();
                return true;
            } catch (error) {
                keyringError = describeError(error);
                keyringErrorRow.subtitle = keyringError;
                keyringErrorRow.visible = true;
                return false;
            }
        };

        keyRow.connect('changed', () => {
            if (keyTimeout)
                GLib.source_remove(keyTimeout);
            keyTimeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
                keyTimeout = 0;
                saveKey();
                return GLib.SOURCE_REMOVE;
            });
        });

        window.connect('close-request', () => {
            if (keyTimeout) {
                GLib.source_remove(keyTimeout);
                keyTimeout = 0;
            }
            saveKey();
            return false;
        });
    }
}
