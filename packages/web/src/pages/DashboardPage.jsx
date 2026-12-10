import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Bar } from 'react-chartjs-2';
import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from 'chart.js';
import { t } from '../i18n';
import { fetchStats } from '../lib/api';
import { formatDay } from '../lib/lis';
import { axisOptions, tooltip } from '../lib/chartOptions';
import useChartTheme from '../lib/useChartTheme';
import LegacyReports from '../components/LegacyReports';

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip);

const TABS = ['overview', 'legacy'];

export default function DashboardPage() {
    const [params, setParams] = useSearchParams();
    const tab = TABS.includes(params.get('tab')) ? params.get('tab') : 'overview';
    const select = (next) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true });

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('dashboard.title')}</h1>
                    <p className="page-lede">{t('dashboard.lede')}</p>
                </div>
            </div>
            <div className="tabs" role="tablist" aria-label={t('dashboard.title')}>
                {TABS.map((name) => (
                    <button
                        key={name}
                        type="button"
                        role="tab"
                        id={`tab-${name}`}
                        aria-selected={tab === name}
                        aria-controls={`panel-${name}`}
                        className={tab === name ? 'tab active' : 'tab'}
                        onClick={() => select(name)}
                    >
                        {t(`dashboard.tab.${name}`)}
                    </button>
                ))}
            </div>
            <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
                {tab === 'overview' ? <Overview /> : <LegacyReports />}
            </div>
        </>
    );
}

// "45 min", "3 h 20 min", "2 d 4 h".
function durationText(minutes) {
    if (minutes == null) return '—';
    const m = Math.round(minutes);
    if (m < 60) return t('duration.minutes', { m });
    if (m < 48 * 60) return t('duration.hours', { h: Math.floor(m / 60), m: m % 60 });
    return t('duration.days', { d: Math.floor(m / 1440), h: Math.floor((m % 1440) / 60) });
}

function Overview() {
    const theme = useChartTheme();
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [test, setTest] = useState('');
    const [state, setState] = useState({ status: 'loading', stats: null });

    const load = useCallback(async () => {
        setState((s) => ({ ...s, status: 'loading' }));
        try {
            const stats = await fetchStats({ ...(from && { from }), ...(to && { to }) });
            setState({ status: 'ready', stats });
        } catch {
            setState({ status: 'error', stats: null });
        }
    }, [from, to]);
    useEffect(() => {
        load();
    }, [load]);

    const stats = state.stats;
    const loading = state.status === 'loading';

    // Tests ordered in the range, per test (panel), most first.
    const byTest = useMemo(() => {
        const totals = new Map();
        for (const g of stats?.ordersByDay ?? []) {
            const row = totals.get(g.code) ?? { code: g.code, name: g.name, count: 0 };
            row.count += g.count;
            totals.set(g.code, row);
        }
        return [...totals.values()].sort((a, b) => b.count - a.count);
    }, [stats]);
    const selected = byTest.find((r) => r.code === test);

    const tiles = [
        { label: t('dashboard.kpi.orders'), value: stats?.orders },
        { label: t('dashboard.kpi.released'), value: stats?.released },
        {
            label: t('dashboard.kpi.turnaround'),
            value: durationText(stats?.turnaround.medianMinutes),
            small: true,
            note: stats && t('dashboard.kpi.turnaroundNote', { count: stats.turnaround.count }),
        },
        {
            label: t('dashboard.kpi.awaitingReview'),
            value: stats?.awaitingReview,
            note: stats && t('dashboard.kpi.urgentOpen', { count: stats.urgentOpen }),
        },
    ];

    return (
        <>
            <div className="toolbar">
                <label className="date-field">
                    <span>{t('dashboard.from')}</span>
                    <input type="date" className="input" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="date-field">
                    <span>{t('dashboard.to')}</span>
                    <input type="date" className="input" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                </label>
                {stats && (
                    <span className="muted small">
                        {t('dashboard.range', { from: formatDay(stats.from), to: formatDay(stats.to), tz: stats.timezone })} · {t('dashboard.historicalExcluded')}
                    </span>
                )}
                <button type="button" className="btn btn-ghost toolbar-end" onClick={load} disabled={loading}>
                    {t('dashboard.refresh')}
                </button>
            </div>

            {state.status === 'error' && (
                <div className="banner banner-error" role="alert">
                    {t('dashboard.loadError')}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={load}>
                        {t('dashboard.tryAgain')}
                    </button>
                </div>
            )}

            <div className="kpi-row">
                {tiles.map((tile) => (
                    <div key={tile.label} className="card kpi">
                        <div className="kpi-label">{tile.label}</div>
                        <div className={`kpi-value ${tile.small ? 'kpi-value-text' : ''}`}>{loading || !stats ? <span className="skeleton skeleton-num" /> : tile.value}</div>
                        {tile.note && !loading && <div className="kpi-note">{tile.note}</div>}
                    </div>
                ))}
            </div>

            <div className="chart-grid">
                <section className="card chart-card">
                    <h2 className="card-title">{t('dashboard.byTest')}</h2>
                    <ByTestChart rows={byTest} selected={test} onSelect={(code) => setTest((c) => (c === code ? '' : code))} theme={theme} />
                </section>
                <section className="card chart-card">
                    <h2 className="card-title">{selected ? t('dashboard.perDayFor', { test: selected.name }) : t('dashboard.perDay')}</h2>
                    <PerDayChart stats={stats} code={test} theme={theme} />
                </section>
            </div>
        </>
    );
}

// Ranked horizontal bars, one hue; the selected test is the accent and the
// rest go grey, so the comparison stays readable.
function ByTestChart({ rows, selected, onSelect, theme }) {
    if (!rows.length) return <div className="chart-box chart-empty">{t('dashboard.noOrders')}</div>;
    const colors = rows.map((r) => (!selected || r.code === selected ? theme['chart-accent'] : theme['chart-muted']));
    const data = {
        labels: rows.map((r) => r.name),
        datasets: [{ data: rows.map((r) => r.count), backgroundColor: colors, hoverBackgroundColor: colors, borderRadius: 4, borderSkipped: 'start', barThickness: 18 }],
    };
    const options = {
        indexAxis: 'y',
        maintainAspectRatio: false,
        animation: false,
        scales: axisOptions(theme, { indexAxis: 'y' }),
        plugins: {
            legend: { display: false },
            tooltip: { ...tooltip(theme), callbacks: { label: (c) => t('dashboard.testsCount', { count: c.parsed.x }) } },
        },
        onClick: (_, els) => els.length && onSelect(rows[els[0].index].code),
        onHover: (e, els) => {
            e.native.target.style.cursor = els.length ? 'pointer' : 'default';
        },
    };
    return (
        <div className="chart-box" role="img" aria-label={`${t('dashboard.byTest')}: ${rows.map((r) => `${r.name} ${r.count}`).join(', ')}`}>
            <Bar data={data} options={options} />
        </div>
    );
}

// One column per lab day in the range, empty days included.
function PerDayChart({ stats, code, theme }) {
    if (!stats) return <div className="chart-box chart-empty" />;
    const counts = new Map();
    for (const g of stats.ordersByDay) if (!code || g.code === code) counts.set(g.day, (counts.get(g.day) ?? 0) + g.count);
    if (!counts.size) return <div className="chart-box chart-empty">{t('dashboard.noOrders')}</div>;
    const days = [];
    for (let d = stats.from; d <= stats.to; d = nextDay(d)) days.push(d);

    const short = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
    const label = (d) => {
        const [y, m, day] = d.split('-').map(Number);
        return short.format(new Date(y, m - 1, day));
    };
    const data = {
        labels: days.map(label),
        datasets: [{ data: days.map((d) => counts.get(d) ?? 0), backgroundColor: theme['chart-accent'], hoverBackgroundColor: theme['chart-accent'], borderRadius: 4, borderSkipped: 'start', maxBarThickness: 28 }],
    };
    const options = {
        maintainAspectRatio: false,
        animation: false,
        scales: axisOptions(theme),
        plugins: {
            legend: { display: false },
            tooltip: {
                ...tooltip(theme),
                callbacks: { title: (items) => formatDay(days[items[0].dataIndex]), label: (c) => t('dashboard.testsCount', { count: c.parsed.y }) },
            },
        },
    };
    return (
        <div className="chart-box" role="img" aria-label={t('dashboard.perDay')}>
            <Bar data={data} options={options} />
        </div>
    );
}

function nextDay(day) {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
