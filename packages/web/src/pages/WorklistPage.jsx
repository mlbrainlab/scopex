import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { t } from '../i18n';
import { fetchOrders } from '../lib/api';
import { formatDateTime, patientInitials, patientName } from '../lib/lis';
import PanelTag from '../components/PanelTag';
import StatusBadge from '../components/StatusBadge';

const FILTERS = {
    open: 'ordered,in_progress',
    ordered: 'ordered',
    in_progress: 'in_progress',
    completed: 'completed',
    cancelled: 'cancelled',
    all: '',
};

export default function WorklistPage() {
    const navigate = useNavigate();
    const [filter, setFilter] = useState('open');
    const [query, setQuery] = useState('');
    const [showImported, setShowImported] = useState(false);
    const [state, setState] = useState({ loading: true, orders: [], error: false });

    useEffect(() => {
        let live = true;
        const timer = setTimeout(
            () => {
                const params = {};
                if (FILTERS[filter]) params.status = FILTERS[filter];
                if (query.trim()) params.q = query.trim();
                if (showImported) params.historical = '1';
                fetchOrders(params)
                    .then((orders) => live && setState({ loading: false, orders, error: false }))
                    .catch(() => live && setState({ loading: false, orders: [], error: true }));
            },
            query ? 250 : 0,
        );
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [filter, query, showImported]);

    const { loading, orders, error } = state;

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('worklist.title')}</h1>
                    <p className="page-lede">{loading ? t('common.loading') : t('worklist.count', { count: orders.length })}</p>
                </div>
                <div className="header-actions">
                    <Link to="/receive" className="btn btn-ghost">
                        {t('nav.receive')}
                    </Link>
                    <Link to="/orders/new" className="btn btn-primary">
                        {t('worklist.newOrder')}
                    </Link>
                </div>
            </div>

            <div className="toolbar">
                <label className="search">
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                        <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    <input type="search" placeholder={t('worklist.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('worklist.search')} />
                </label>
                <select className="select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('worklist.filter')}>
                    {Object.keys(FILTERS).map((f) => (
                        <option key={f} value={f}>
                            {t(`worklist.filter.${f}`)}
                        </option>
                    ))}
                </select>
                <label className="check-line small">
                    <input type="checkbox" checked={showImported} onChange={(e) => setShowImported(e.target.checked)} />
                    {t('worklist.showImported')}
                </label>
            </div>

            {error && (
                <div className="banner banner-error" role="alert">
                    {t('worklist.loadError')}
                </div>
            )}

            <div className="card table-card">
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>{t('order.patient')}</th>
                            <th>{t('order.accession')}</th>
                            <th>{t('order.tests')}</th>
                            <th className="hide-sm">{t('order.specimens')}</th>
                            <th className="hide-sm">{t('order.ordered')}</th>
                            <th>{t('order.status')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading &&
                            [0, 1, 2].map((i) => (
                                <tr key={i}>
                                    <td colSpan={6}>
                                        <span className="skeleton" />
                                    </td>
                                </tr>
                            ))}
                        {!loading &&
                            orders.map((o) => (
                                <tr key={o._id} className="row-clickable" onClick={() => navigate(`/orders/${o.accession}`)}>
                                    <td className="cell-primary">
                                        <div className="patient">
                                            <span className="avatar" aria-hidden="true">
                                                {patientInitials(o.patient)}
                                            </span>
                                            <div>
                                                <Link to={`/orders/${o.accession}`} className="patient-name row-link" onClick={(e) => e.stopPropagation()}>
                                                    {patientName(o.patient)}
                                                </Link>
                                                <div className="muted small">{o.patient?.mrn}</div>
                                            </div>
                                        </div>
                                    </td>
                                    <td className="cell-meta">
                                        <span className="mono">{o.accession}</span>
                                        {o.priority === 'urgent' && <span className="urgent">{t('order.urgent')}</span>}
                                        {o.source === 'historical' && <span className="status status-neutral">{t('order.imported')}</span>}
                                    </td>
                                    <td className="cell-secondary">
                                        <div className="tag-list">
                                            {o.panels.map((p) => (
                                                <PanelTag key={p.code} panel={p} />
                                            ))}
                                        </div>
                                    </td>
                                    <td className="hide-sm num">{t('worklist.received', { received: o.specimens.received, total: o.specimens.total - o.specimens.rejected })}</td>
                                    <td className="hide-sm nowrap cell-meta">{formatDateTime(o.createdAt)}</td>
                                    <td className="cell-tertiary">
                                        <StatusBadge status={o.status} />
                                    </td>
                                </tr>
                            ))}
                        {!loading && orders.length === 0 && (
                            <tr>
                                <td colSpan={6} className="empty">
                                    {query || filter !== 'open' ? t('worklist.noMatches') : t('worklist.empty')}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
        </>
    );
}
