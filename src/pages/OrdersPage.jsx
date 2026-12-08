import { useMemo, useState } from 'react';
import { sampleOrders } from '../data/sampleOrders';
import { templateNames } from '../data/templates';
import { formatDate, initials } from '../lib/format';
import TemplateTag from '../components/TemplateTag';
import ReportDrawer from '../components/ReportDrawer';

export default function OrdersPage() {
    const [query, setQuery] = useState('');
    const [test, setTest] = useState('');
    const [activeOrder, setActiveOrder] = useState(null);
    const [completed, setCompleted] = useState(() => new Set());

    const orders = useMemo(() => {
        const q = query.trim().toLowerCase();
        return sampleOrders.filter(
            (o) =>
                (!test || o.labTest === test) &&
                (!q || [o.patientName, o.labID, o.caseID].some((v) => v.toLowerCase().includes(q))),
        );
    }, [query, test]);

    const pending = sampleOrders.filter((o) => !completed.has(o.caseID)).length;

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>Lab orders</h1>
                    <p className="page-lede">
                        {pending} of {sampleOrders.length} orders waiting for results. Pick an order to enter its report.
                    </p>
                </div>
                <span className="badge badge-neutral" title="There is no orders backend yet; these orders are placeholders.">
                    Sample data
                </span>
            </div>

            <div className="toolbar">
                <label className="search">
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                        <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    <input
                        type="search"
                        placeholder="Search patient, lab ID or case ID"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        aria-label="Search orders"
                    />
                </label>
                <select className="select" value={test} onChange={(e) => setTest(e.target.value)} aria-label="Filter by test">
                    <option value="">All tests</option>
                    {templateNames.map((n) => (
                        <option key={n}>{n}</option>
                    ))}
                </select>
            </div>

            <div className="card table-card">
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>Patient</th>
                            <th>Test</th>
                            <th className="hide-sm">Lab ID</th>
                            <th className="hide-sm">Case ID</th>
                            <th>Requested</th>
                            <th>Status</th>
                            <th aria-label="Actions" />
                        </tr>
                    </thead>
                    <tbody>
                        {orders.map((o) => {
                            const done = completed.has(o.caseID);
                            return (
                                <tr key={o.caseID} className="row-clickable" onClick={() => setActiveOrder(o)}>
                                    <td className="cell-primary">
                                        <div className="patient">
                                            <span className="avatar" aria-hidden="true">
                                                {initials(o.patientName)}
                                            </span>
                                            <span className="patient-name">{o.patientName}</span>
                                        </div>
                                    </td>
                                    <td className="cell-secondary">
                                        <TemplateTag name={o.labTest} />
                                    </td>
                                    <td className="num hide-sm">{o.labID}</td>
                                    <td className="num hide-sm">{o.caseID}</td>
                                    <td className="nowrap cell-meta">{formatDate(o.requested)}</td>
                                    <td className="cell-tertiary">
                                        {done ? (
                                            <span className="status status-good">
                                                <StatusIcon done /> Reported
                                            </span>
                                        ) : (
                                            <span className="status status-pending">
                                                <StatusIcon /> Awaiting results
                                            </span>
                                        )}
                                    </td>
                                    <td className="cell-action">
                                        <button
                                            type="button"
                                            className={done ? 'btn btn-ghost btn-sm' : 'btn btn-primary btn-sm'}
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setActiveOrder(o);
                                            }}
                                        >
                                            {done ? 'Add another' : 'Enter results'}
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                        {orders.length === 0 && (
                            <tr>
                                <td colSpan={7} className="empty">
                                    No orders match your search.
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            <ReportDrawer
                order={activeOrder}
                onClose={() => setActiveOrder(null)}
                onSubmitted={(order) => {
                    setCompleted((s) => new Set(s).add(order.caseID));
                    setActiveOrder(null);
                }}
            />
        </>
    );
}

function StatusIcon({ done }) {
    return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {done ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <><circle cx="12" cy="12" r="8.5" /><path d="M12 8v4.5l3 2" /></>}
        </svg>
    );
}
