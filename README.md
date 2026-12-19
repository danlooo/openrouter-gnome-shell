# OpenRouter Usage

A GNOME Shell extension that shows OpenRouter token usage in the top bar for a
choice of reporting periods: today, yesterday, this week, the previous week,
this month, the previous month, this year, the previous year, or the past 15
minutes, 30 minutes, 1 hour, 3 hours, 24 hours, 48 hours, 7 days, 30 days, or
365 days.

> [!WARNING]
> **Experimental software.** This extension is provided “as is”, without
> warranty of any kind. Use it at your own risk. See the GNU General Public
> License for the full disclaimer of liability.

![](screenshoot.png)

## Requirements

- GNOME Shell 45–51
- An OpenRouter **management API key** with analytics read access

A **read-only** management key is sufficient; read/write access is not needed.
A normal inference key cannot read usage analytics. Create a management key at
<https://openrouter.ai/settings/management-keys>.

## Setup

1. `git clone https://github.com/danlooo/openrouter-gnome-shell.git ~/.local/share/gnome-shell/extensions/openrouter@danlooo.github.io `
2. Log out and back in so GNOME Shell discovers the extension.
3. Enable **OpenRouter Usage** in the Extensions app.
4. Open the extension preferences and paste the management key.
5. Optionally choose the reporting period, whether the panel shows tokens, cost
   or requests, the cost currency, the refresh interval, and whether period
   boundaries follow local time or UTC.

The panel shows the selected metric for the selected period, for example
`12.3k tok`, `$0.42` or `128 req`. Click it for the same value with its absolute
and percentage change versus the previous period, a chart of the selected
metric over the selected period, the summary table, and refresh controls.

Costs are reported by OpenRouter in US dollars. The default currency follows
the GNOME region setting or the system locale, and can be changed to any ISO
4217 currency. Amounts are converted with daily exchange rates from
<https://www.exchangerate-api.com> (`open.er-api.com`).

## How it works

The extension calls OpenRouter's `POST /api/v1/analytics/query` endpoint with a
time range matching the selected period, and uses the API's granularity
parameter for the chart buckets (minutes, hours, days, or months depending on
the period). “This week” starts on Monday;
day-based rolling periods include today plus the preceding days, while sub-day
rolling periods are exact offsets from the current time. The day boundary
(local time or UTC) is configurable. It refreshes on the configured interval and
at midnight.
The key is stored in GNOME Keyring and is sent only to `openrouter.ai`. The key
is never written to dconf. If the selected cost currency is not USD, the
extension also fetches USD exchange rates; no key or usage data is sent.

OpenRouter's `/api/v1/activity` endpoint only returns completed UTC days, so the
analytics endpoint is used to include usage from the current day.

## Notes

- Analytics data may lag slightly behind live usage.
- If the key is invalid or lacks management/analytics permissions, the panel
  shows `—` and the menu shows the API error.

## License

GPL-2.0-or-later. See [LICENSE.md](LICENSE.md) for the GNU General Public
License, version 2.
