// SPDX-License-Identifier: GPL-2.0-or-later
// SPDX-FileCopyrightText: 2026 danlooo

// Reporting periods. Day-based rolling periods include today and the preceding
// days; sub-day rolling periods are exact offsets from the current time.
export const PERIODS = {
    today: {title: 'today'},
    yesterday: {title: 'yesterday'},
    week: {title: 'this week'},
    prevWeek: {title: 'previous week'},
    month: {title: 'this month'},
    prevMonth: {title: 'previous month'},
    year: {title: 'this year'},
    prevYear: {title: 'previous year'},
    last15m: {title: 'past 15 minutes'},
    last30m: {title: 'past 30 minutes'},
    last1h: {title: 'past 1 hour'},
    last3h: {title: 'past 3 hours'},
    last24h: {title: 'past 24 hours'},
    last48h: {title: 'past 48 hours'},
    last7: {title: 'last 7 days', days: 7},
    last30: {title: 'last 30 days', days: 30},
    last365: {title: 'last 365 days', days: 365},
};

// Time bucket size for the chart. Minute queries are limited to 3 hours,
// hour queries to 31 days, so longer periods use coarser buckets.
export function periodGranularity(period) {
    switch (period) {
    case 'last15m':
    case 'last30m':
    case 'last1h':
    case 'last3h':
        return 'minute';
    case 'last24h':
    case 'last48h':
    case 'today':
    case 'yesterday':
        return 'hour';
    case 'week':
    case 'prevWeek':
    case 'month':
    case 'prevMonth':
    case 'last7':
    case 'last30':
        return 'day';
    case 'year':
    case 'prevYear':
    case 'last365':
    default:
        return 'month';
    }
}

const PREVIOUS_TITLES = {
    today: 'yesterday',
    yesterday: 'the day before',
    week: 'last week',
    prevWeek: 'the week before',
    month: 'last month',
    prevMonth: 'the month before',
    year: 'last year',
    prevYear: 'the year before',
    last15m: 'prev 15 min',
    last30m: 'prev 30 min',
    last1h: 'prev 1 h',
    last3h: 'prev 3 h',
    last24h: 'prev 24 h',
    last48h: 'prev 48 h',
    last7: 'prev 7 d',
    last30: 'prev 30 d',
    last365: 'prev 365 d',
};

export function previousPeriodTitle(period) {
    return PREVIOUS_TITLES[period] ?? 'the previous period';
}

const SUMMARY_TITLES = {
    today: 'today',
    yesterday: 'yesterday',
    week: 'this week',
    prevWeek: 'last week',
    month: 'this month',
    prevMonth: 'last month',
    year: 'this year',
    prevYear: 'last year',
    last15m: 'past 15 min',
    last30m: 'past 30 min',
    last1h: 'past 1 h',
    last3h: 'past 3 h',
    last24h: 'past 24 h',
    last48h: 'past 48 h',
    last7: 'past 7 d',
    last30: 'past 30 d',
    last365: 'past 365 d',
};

export function periodSummaryTitle(period) {
    return SUMMARY_TITLES[period] ?? 'in this period';
}

function addMonthsClamped(date, months, local) {
    const day = local ? date.getDate() : date.getUTCDate();
    const result = addMonths(date, months, local);
    if ((local ? result.getDate() : result.getUTCDate()) !== day) {
        if (local)
            result.setDate(0);
        else
            result.setUTCDate(0);
    }
    return result;
}

function addYearsClamped(date, years, local) {
    const month = local ? date.getMonth() : date.getUTCMonth();
    const result = addYears(date, years, local);
    if ((local ? result.getMonth() : result.getUTCMonth()) !== month) {
        if (local)
            result.setDate(0);
        else
            result.setUTCDate(0);
    }
    return result;
}

// The comparable period before the selected one, used for the menu delta.
// Calendar periods are shifted by one unit so partial periods are compared at
// the same elapsed point; rolling periods use an equally long preceding window.
export function previousPeriodRange(period, local, now = new Date()) {
    const {start, end} = periodRange(period, local, now);

    switch (period) {
    case 'today':
    case 'yesterday':
        return {start: addDays(start, -1, local), end: addDays(end, -1, local)};
    case 'week':
    case 'prevWeek':
        return {start: addDays(start, -7, local), end: addDays(end, -7, local)};
    case 'month':
    case 'prevMonth':
        return {
            start: addMonthsClamped(start, -1, local),
            end: addMonthsClamped(end, -1, local),
        };
    case 'year':
    case 'prevYear':
        return {
            start: addYearsClamped(start, -1, local),
            end: addYearsClamped(end, -1, local),
        };
    default: {
        const span = Math.max(1, end.getTime() - start.getTime());
        return {start: new Date(start.getTime() - span), end: new Date(start)};
    }
    }
}

export function startOfDay(date, local) {
    return local
        ? new Date(date.getFullYear(), date.getMonth(), date.getDate())
        : new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addDays(date, days, local) {
    const result = new Date(date);
    if (local)
        result.setDate(result.getDate() + days);
    else
        result.setUTCDate(result.getUTCDate() + days);
    return result;
}

function startOfWeek(date, local) {
    const today = startOfDay(date, local);
    const weekday = local ? today.getDay() : today.getUTCDay();
    return addDays(today, -((weekday + 6) % 7), local); // Monday
}

function startOfMonth(date, local) {
    return local
        ? new Date(date.getFullYear(), date.getMonth(), 1)
        : new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function startOfYear(date, local) {
    return local
        ? new Date(date.getFullYear(), 0, 1)
        : new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
}

function addMonths(date, months, local) {
    const result = new Date(date);
    if (local)
        result.setMonth(result.getMonth() + months);
    else
        result.setUTCMonth(result.getUTCMonth() + months);
    return result;
}

function addYears(date, years, local) {
    const result = new Date(date);
    if (local)
        result.setFullYear(result.getFullYear() + years);
    else
        result.setUTCFullYear(result.getUTCFullYear() + years);
    return result;
}

export function periodRange(period, local, now = new Date()) {
    const today = startOfDay(now, local);
    const hoursAgo = hours => ({start: new Date(now.getTime() - hours * 3600000), end: now});

    switch (period) {
    case 'last15m':
        return hoursAgo(0.25);
    case 'last30m':
        return hoursAgo(0.5);
    case 'last1h':
        return hoursAgo(1);
    case 'last3h':
        return hoursAgo(3);
    case 'last24h':
        return hoursAgo(24);
    case 'last48h':
        return hoursAgo(48);
    case 'yesterday':
        return {start: addDays(today, -1, local), end: today};
    case 'week':
        return {start: startOfWeek(now, local), end: now};
    case 'prevWeek': {
        const end = startOfWeek(now, local);
        return {start: addDays(end, -7, local), end};
    }
    case 'last7':
        return {start: addDays(today, -6, local), end: now};
    case 'last30':
        return {start: addDays(today, -29, local), end: now};
    case 'last365':
        return {start: addDays(today, -364, local), end: now};
    case 'month':
        return {start: startOfMonth(now, local), end: now};
    case 'prevMonth': {
        const end = startOfMonth(now, local);
        return {start: addMonths(end, -1, local), end};
    }
    case 'year':
        return {start: startOfYear(now, local), end: now};
    case 'prevYear': {
        const end = startOfYear(now, local);
        return {start: addYears(end, -1, local), end};
    }
    case 'today':
    default:
        return {start: today, end: now};
    }
}
