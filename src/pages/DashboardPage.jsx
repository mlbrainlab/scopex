import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bar } from 'react-chartjs-2';
import { BarElement, CategoryScale, Chart as ChartJS, LinearScale, Tooltip } from 'chart.js';
import { attachmentUrl, fetchSubmissions, normalizeSubmission } from '../lib/api';
import { templateNames, labelFor, getTemplate } from '../data/templates';
import { formatDate, isoDay } from '../lib/format';
import useChartTheme from '../lib/useChartTheme';
import TemplateTag from '../components/TemplateTag';
import Drawer from '../components/Drawer';

ChartJS.register(BarElement, CategoryScale, LinearScale, Tooltip);

const DAY = 86_400_000;

export default function DashboardPage() {
    const [state, setState] = useState({ status: 'loading', rows: [] });
    const [test, setTest] = useState('');
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState(null);
    const theme = useChartTheme();

    const load = useCallback(async () => {
        setState((s) => ({ ...s, status: 'loading' }));
        try {
            const data = await fetchSubmissions();
            setState({ status: 'ready', rows: data.map(normalizeSubmission) });
        } catch (err) {
            console.error('Error fetching submissions:', err);
            setState({ status: 'error', rows: [] });
        }
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    // Everything except the test filter; the by-test chart uses this so the
    // other tests stay visible for comparison while one is highlighted.
    const inRange = useMemo(() => {
        const q = query.trim().toLowerCase();
        const fromD = from ? new Date(`${from}T00:00`) : null;
        const toD = to ? new Date(`${to}T23:59:59`) : null;
        return state.rows.filter(
            (r) =>
                (!fromD || (r.date && r.date >= fromD)) &&
                (!toD || (r.date && r.date <= toD)) &&
                (!q || [r.patientName, r.labID, r.caseID].some((v) => v && String(v).toLowerCase().includes(q))),
        );
    }, [state.rows, from, to, query]);

    const rows = useMemo(
        () => inRange.filter((r) => !test || r.templateName === test).sort((a, b) => (b.date ?? 0) - (a.date ?? 0)),
        [inRange, test],
    );

    const filtersActive = test || from || to || query;
    const clearFilters = () => {
        setTest('');
        setFrom('');
        setTo('');
        setQuery('');
    };

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>Dashboard</h1>
                    <p className="page-lede">Submitted lab reports. Click a test in the chart to filter by it.</p>
                </div>
                <button type="button" className="btn btn-ghost" onClick={load} disabled={state.status === 'loading'}>
                    Refresh
                </button>
            </div>

            <div className="toolbar">
                <select className="select" value={test} onChange={(e) => setTest(e.target.value)} aria-label="Test">
                    <option value="">All tests</option>
                    {templateNames.map((n) => (
                        <option key={n}>{n}</option>
                    ))}
                </select>
                <label className="date-field">
                    <span>From</span>
                    <input type="date" className="input" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
                </label>
                <label className="date-field">
                    <span>To</span>
                    <input type="date" className="input" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
                </label>
                <label className="search">
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                        <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    <input type="search" placeholder="Patient, lab ID or case ID" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search reports" />
                </label>
                {filtersActive && (
                    <button type="button" className="link-btn" onClick={clearFilters}>
                        Clear filters
                    </button>
                )}
            </div>

            {state.status === 'error' && (
                <div className="banner banner-error" role="alert">
                    <strong>Couldn’t load reports.</strong> The API didn’t respond.
                    <button type="button" className="btn btn-ghost btn-sm" onClick={load}>
                        Try again
                    </button>
                </div>
            )}

            <Kpis rows={rows} loading={state.status === 'loading'} />

            <div className="chart-grid">
                <section className="card chart-card">
                    <h2 className="card-title">Reports by test</h2>
                    <ByTestChart rows={inRange} selected={test} onSelect={(n) => setTest((t) => (t === n ? '' : n))} theme={theme} />
                </section>
                <section className="card chart-card">
                    <h2 className="card-title">Reports over time</h2>
                    <OverTimeChart rows={rows} theme={theme} />
                </section>
            </div>

            <section className="card table-card">
                <div className="card-head">
                    <h2 className="card-title">Reports</h2>
                    <span className="muted">
                        {rows.length} {rows.length === 1 ? 'report' : 'reports'}
                    </span>
                </div>
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>Patient</th>
                            <th>Test</th>
                            <th>Report date</th>
                            <th className="hide-sm">Lab ID</th>
                            <th className="hide-sm">Case ID</th>
                            <th aria-label="Actions" />
                        </tr>
                    </thead>
                    <tbody>
                        {state.status === 'loading' &&
                            Array.from({ length: 4 }, (_, i) => (
                                <tr key={i} className="skeleton-row">
                                    <td colSpan={6}>
                                        <span className="skeleton" />
                                    </td>
                                </tr>
                            ))}
                        {state.status !== 'loading' &&
                            rows.map((r) => (
                                <tr key={r.id} className="row-clickable" onClick={() => setSelected(r)}>
                                    <td className="patient-name cell-primary">{r.patientName ?? <span className="muted">Unknown</span>}</td>
                                    <td className="cell-secondary">
                                        <TemplateTag name={r.templateName} />
                                    </td>
                                    <td className="nowrap cell-tertiary muted">{formatDate(r.date)}</td>
                                    <td className="num hide-sm">{r.labID ?? '—'}</td>
                                    <td className="num hide-sm">{r.caseID ?? '—'}</td>
                                    <td className="cell-action">
                                        <button
                                            type="button"
                                            className="btn btn-ghost btn-sm"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setSelected(r);
                                            }}
                                        >
                                            View
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        {state.status === 'ready' && rows.length === 0 && (
                            <tr>
                                <td colSpan={6} className="empty">
                                    {state.rows.length === 0 ? 'No reports have been submitted yet.' : 'No reports match these filters.'}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </section>

            <ReportDetails report={selected} onClose={() => setSelected(null)} />
        </>
    );
}

function Kpis({ rows, loading }) {
    const patients = new Set(rows.map((r) => r.patientName || r.labID).filter(Boolean)).size;
    const weekAgo = Date.now() - 7 * DAY;
    const lastWeek = rows.filter((r) => r.date && r.date.getTime() >= weekAgo).length;
    const counts = countBy(rows, (r) => r.templateName);
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];

    const tiles = [
        { label: 'Reports', value: rows.length },
        { label: 'Patients', value: patients },
        { label: 'Last 7 days', value: lastWeek },
        { label: 'Most common test', value: top ? top[0] : '—', small: true, note: top ? `${top[1]} reports` : null },
    ];
    return (
        <div className="kpi-row">
            {tiles.map((t) => (
                <div key={t.label} className="card kpi">
                    <div className="kpi-label">{t.label}</div>
                    <div className={`kpi-value ${t.small ? 'kpi-value-text' : ''}`}>{loading ? <span className="skeleton skeleton-num" /> : t.value}</div>
                    {t.note && !loading && <div className="kpi-note">{t.note}</div>}
                </div>
            ))}
        </div>
    );
}

function axisOptions(theme, { indexAxis = 'x' } = {}) {
    const value = {
        beginAtZero: true,
        ticks: { precision: 0, color: theme['text-secondary'], font: { size: 12 } },
        grid: { color: theme['chart-grid'] },
        border: { display: false },
    };
    const category = {
        ticks: { color: theme['text-secondary'], font: { size: 12 }, autoSkip: true, maxRotation: 0 },
        grid: { display: false },
        border: { color: theme['chart-axis'] },
    };
    return indexAxis === 'y' ? { x: value, y: category } : { x: category, y: value };
}

function tooltip(theme) {
    return {
        backgroundColor: theme['surface-raised'],
        titleColor: theme['text-primary'],
        bodyColor: theme['text-secondary'],
        borderColor: theme.border,
        borderWidth: 1,
        padding: 10,
        displayColors: false,
        cornerRadius: 8,
    };
}

// Ranked horizontal bars, one hue. The selected test is the accent and the
// rest go grey (emphasis), so the comparison stays readable.
function ByTestChart({ rows, selected, onSelect, theme }) {
    const counts = countBy(rows, (r) => r.templateName);
    const entries = templateNames.map((n) => [n, counts[n] ?? 0]).sort((a, b) => b[1] - a[1]);
    const colors = entries.map(([n]) => (!selected || n === selected ? theme['chart-accent'] : theme['chart-muted']));

    const data = {
        labels: entries.map(([n]) => n),
        datasets: [{ data: entries.map(([, c]) => c), backgroundColor: colors, borderRadius: 4, borderSkipped: 'start', barThickness: 18, hoverBackgroundColor: colors }],
    };
    const options = {
        indexAxis: 'y',
        maintainAspectRatio: false,
        animation: false,
        scales: axisOptions(theme, { indexAxis: 'y' }),
        plugins: {
            legend: { display: false },
            tooltip: { ...tooltip(theme), callbacks: { label: (c) => `${c.parsed.x} ${c.parsed.x === 1 ? 'report' : 'reports'}` } },
        },
        onClick: (_, els) => els.length && onSelect(entries[els[0].index][0]),
        onHover: (e, els) => {
            e.native.target.style.cursor = els.length ? 'pointer' : 'default';
        },
    };
    return (
        <div className="chart-box" role="img" aria-label={`Reports by test: ${entries.map(([n, c]) => `${n} ${c}`).join(', ')}`}>
            <Bar data={data} options={options} />
        </div>
    );
}

// One column per day, week or month depending on how long the range is.
function OverTimeChart({ rows, theme }) {
    const dated = rows.filter((r) => r.date);
    if (dated.length === 0) {
        return <div className="chart-box chart-empty">No dated reports in this range.</div>;
    }
    const times = dated.map((r) => r.date.getTime());
    const span = (Math.max(...times) - Math.min(...times)) / DAY;
    const unit = span <= 45 ? 'day' : span <= 26 * 7 ? 'week' : 'month';
    const buckets = fillBuckets(dated, unit);

    const data = {
        labels: buckets.map((b) => b.label),
        datasets: [{ data: buckets.map((b) => b.count), backgroundColor: theme['chart-accent'], hoverBackgroundColor: theme['chart-accent'], borderRadius: 4, borderSkipped: 'start', maxBarThickness: 28 }],
    };
    const options = {
        maintainAspectRatio: false,
        animation: false,
        scales: axisOptions(theme),
        plugins: {
            legend: { display: false },
            tooltip: {
                ...tooltip(theme),
                callbacks: {
                    title: (items) => buckets[items[0].dataIndex].title,
                    label: (c) => `${c.parsed.y} ${c.parsed.y === 1 ? 'report' : 'reports'}`,
                },
            },
        },
    };
    return (
        <div className="chart-box" role="img" aria-label={`Reports per ${unit}`}>
            <Bar data={data} options={options} />
        </div>
    );
}

function fillBuckets(rows, unit) {
    const startOf = (d) => {
        const x = new Date(d.getFullYear(), d.getMonth(), unit === 'month' ? 1 : d.getDate());
        if (unit === 'week') x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // Monday
        return x;
    };
    const step = (d) => (unit === 'month' ? new Date(d.getFullYear(), d.getMonth() + 1, 1) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + (unit === 'week' ? 7 : 1)));
    const counts = countBy(rows, (r) => isoDay(startOf(r.date)));
    const starts = rows.map((r) => startOf(r.date).getTime());
    const short = new Intl.DateTimeFormat(undefined, unit === 'month' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });

    const out = [];
    for (let d = new Date(Math.min(...starts)); d.getTime() <= Math.max(...starts); d = step(d)) {
        out.push({
            label: short.format(d),
            title: unit === 'week' ? `Week of ${formatDate(d)}` : unit === 'month' ? new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(d) : formatDate(d),
            count: counts[isoDay(d)] ?? 0,
        });
    }
    return out;
}

function ReportDetails({ report, onClose }) {
    if (!report) return null;
    const template = getTemplate(report.templateName);
    const order = template ? [...template.requiredFields, ...template.optionalFields].map((f) => f.key) : [];
    const results = [...report.results].sort((a, b) => rank(order, a[0]) - rank(order, b[0]));

    return (
        <Drawer open onClose={onClose} title={report.patientName ?? 'Unknown patient'} subtitle={<TemplateTag name={report.templateName} />} width={480}>
            <dl className="meta-grid">
                <div>
                    <dt>Report date</dt>
                    <dd>{formatDate(report.date)}</dd>
                </div>
                <div>
                    <dt>Lab ID</dt>
                    <dd>{report.labID ?? '—'}</dd>
                </div>
                <div>
                    <dt>Case ID</dt>
                    <dd>{report.caseID ?? '—'}</dd>
                </div>
                {report.age && (
                    <div>
                        <dt>Age</dt>
                        <dd>{report.age}</dd>
                    </div>
                )}
            </dl>
            <h3 className="section-title">Results</h3>
            {results.length ? (
                <dl className="results">
                    {results.map(([k, v]) => (
                        <div key={k} className="result-row">
                            <dt>{labelFor(k)}</dt>
                            <dd>{String(v)}</dd>
                        </div>
                    ))}
                </dl>
            ) : (
                <p className="muted">No results recorded.</p>
            )}
            {report.attachmentId && (
                <a className="btn btn-ghost attachment-link" href={attachmentUrl(report.attachmentId)}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 4v12M7 11l5 5 5-5M5 20h14" />
                    </svg>
                    Download attachment
                </a>
            )}
            {report.legacyFile && <p className="muted attachment-note">This report had an attachment in old storage that is no longer available.</p>}
        </Drawer>
    );
}

function rank(order, key) {
    const i = order.indexOf(key);
    return i === -1 ? Infinity : i;
}

function countBy(items, keyFn) {
    const out = {};
    for (const it of items) {
        const k = keyFn(it);
        out[k] = (out[k] ?? 0) + 1;
    }
    return out;
}
