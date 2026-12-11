import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '../i18n';
import { cancelPrintJob, createPrinter, errorMessage, fetchBridges, fetchPrinters, fetchPrintJobs, retryPrintJob, updatePrinter } from '../lib/api';
import { formatDateTime } from '../lib/lis';
import { useToast } from '../components/Toast';
import Drawer from '../components/Drawer';

// Admin → Label printers. Zebra-compatible printers on the lab network, each
// reached through a lab bridge; failed print jobs wait here to be retried.
export default function PrintersPage() {
    const notify = useToast();
    const [printers, setPrinters] = useState(null);
    const [failed, setFailed] = useState([]);
    const [error, setError] = useState(false);
    // The printer being edited: {} for a new one.
    const [editing, setEditing] = useState(null);

    const load = useCallback(
        () =>
            Promise.all([fetchPrinters(), fetchPrintJobs('failed')]).then(([p, j]) => {
                setPrinters(p);
                setFailed(j);
            }, () => setError(true)),
        [],
    );
    useEffect(() => {
        load();
    }, [load]);

    const act = async (fn, job, message) => {
        try {
            await fn(job._id);
            notify(message);
            await load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('printers.title')}</h1>
                    <p className="page-lede">{t('printers.lede')}</p>
                </div>
                <div className="row-actions">
                    <Link to="/admin/bridges" className="btn btn-ghost">
                        {t('nav.bridges')}
                    </Link>
                    <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
                        {t('printers.add')}
                    </button>
                </div>
            </div>

            {error && <p className="banner banner-error">{t('common.failed')}</p>}
            {!printers && !error && <p className="muted">{t('common.loading')}</p>}
            {printers?.length === 0 && <p className="empty">{t('printers.none')}</p>}
            {printers?.length > 0 && (
                <section className="card table-card">
                    <div className="table-scroll">
                        <table className="table table-cards">
                            <thead>
                                <tr>
                                    <th scope="col">{t('printers.name')}</th>
                                    <th scope="col">{t('printers.bridge')}</th>
                                    <th scope="col">{t('printers.host')}</th>
                                    <th scope="col">{t('printers.dpi')}</th>
                                    <th scope="col">{t('printers.state')}</th>
                                    <th scope="col">
                                        <span className="visually-hidden">{t('common.actions')}</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {printers.map((p) => (
                                    <tr key={p._id} className={p.active ? undefined : 'row-muted'}>
                                        <td data-label={t('printers.name')}>
                                            <strong>{p.name}</strong> {p.isDefault && <span className="badge badge-neutral">{t('printers.default')}</span>}
                                        </td>
                                        <td data-label={t('printers.bridge')} className="small">
                                            {p.bridgeName}
                                        </td>
                                        <td data-label={t('printers.host')} className="small mono">
                                            {p.host}:{p.port}
                                        </td>
                                        <td data-label={t('printers.dpi')} className="small nowrap">
                                            {t('printers.dpiOption', { dpi: p.dpi })}
                                        </td>
                                        <td data-label={t('printers.state')} className="small">
                                            {printerState(p)}
                                        </td>
                                        <td>
                                            <div className="row-actions">
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(p)}>
                                                    {t('common.edit')}
                                                </button>
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            <section className="stack-sm section-gap">
                <h2 className="section-title">{t('printers.failedTitle')}</h2>
                <p className="muted small">{t('printers.failedLede')}</p>
                {failed.length === 0 ? (
                    <p className="empty">{t('printers.failedNone')}</p>
                ) : (
                    <div className="card table-card">
                        <div className="table-scroll">
                            <table className="table table-cards">
                                <thead>
                                    <tr>
                                        <th scope="col">{t('printers.queued')}</th>
                                        <th scope="col">{t('printers.printer')}</th>
                                        <th scope="col">{t('printers.labels')}</th>
                                        <th scope="col">{t('printers.reason')}</th>
                                        <th scope="col">
                                            <span className="visually-hidden">{t('common.actions')}</span>
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {failed.map((j) => (
                                        <tr key={j._id}>
                                            <td data-label={t('printers.queued')} className="small nowrap">
                                                {formatDateTime(j.queuedAt)}
                                                {j.createdBy?.name && <span className="muted block">{j.createdBy.name}</span>}
                                            </td>
                                            <td data-label={t('printers.printer')} className="small">
                                                {j.printerName}
                                            </td>
                                            <td data-label={t('printers.labels')} className="small">
                                                {j.labels}
                                            </td>
                                            <td data-label={t('printers.reason')} className="small">
                                                {j.lastError}
                                            </td>
                                            <td>
                                                <div className="row-actions">
                                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(retryPrintJob, j, t('printers.retried'))}>
                                                        {t('printers.retry')}
                                                    </button>
                                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(cancelPrintJob, j, t('printers.cancelled'))}>
                                                        {t('common.remove')}
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </section>

            <PrinterDrawer
                printer={editing}
                onClose={() => setEditing(null)}
                onSaved={async () => {
                    setEditing(null);
                    await load();
                }}
            />
        </>
    );
}

function printerState(p) {
    if (!p.active) return t('printers.inactive');
    if (p.bridgeRevoked) return t('printers.bridgeRemoved');
    if (!p.bridgeSeen) return t('printers.bridgeNotSeen');
    if (!p.bridgeCanPrint) return <span className="text-warning">{t('printers.bridgeOld')}</span>;
    return t('printers.ready');
}

const blank = { name: '', bridge: '', host: '', port: '9100', dpi: '203', isDefault: false, active: true };

function PrinterDrawer({ printer, onClose, onSaved }) {
    const notify = useToast();
    const [form, setForm] = useState(blank);
    const [bridges, setBridges] = useState([]);
    const [busy, setBusy] = useState(false);
    const isNew = !printer?._id;

    useEffect(() => {
        if (!printer) return;
        fetchBridges().then(
            (list) => setBridges(list.filter((b) => !b.revokedAt)),
            () => {},
        );
        setForm(
            printer._id
                ? { name: printer.name, bridge: String(printer.bridge), host: printer.host, port: String(printer.port ?? 9100), dpi: String(printer.dpi), isDefault: printer.isDefault, active: printer.active }
                : blank,
        );
    }, [printer]);

    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        const body = { name: form.name.trim(), bridge: form.bridge, host: form.host.trim(), port: Number(form.port), dpi: Number(form.dpi), isDefault: form.isDefault, active: form.active };
        try {
            if (isNew) await createPrinter(body);
            else await updatePrinter(printer._id, body);
            notify(t('printers.saved'));
            await onSaved();
        } catch (err) {
            const issues = err?.response?.data?.issues?.map((i) => `${i.path}: ${i.message}`).join('; ');
            notify(issues || errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Drawer
            open={Boolean(printer)}
            onClose={onClose}
            title={isNew ? t('printers.add') : t('printers.editTitle', { name: printer?.name ?? '' })}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button type="submit" form="printer-form" className="btn btn-primary" disabled={busy}>
                        {t('common.save')}
                    </button>
                </>
            }
        >
            <form id="printer-form" className="stack" onSubmit={submit} noValidate>
                <div className="field-grid">
                    <div className="field">
                        <label htmlFor="p-name">{t('printers.name')}</label>
                        <input id="p-name" className="input" value={form.name} onChange={set('name')} maxLength={80} placeholder={t('printers.namePlaceholder')} data-autofocus required />
                    </div>
                    <div className="field">
                        <label htmlFor="p-bridge">{t('printers.bridge')}</label>
                        <select id="p-bridge" className="select" value={form.bridge} onChange={set('bridge')} required>
                            <option value="">{t('common.choose')}</option>
                            {bridges.map((b) => (
                                <option key={b._id} value={b._id}>
                                    {b.name}
                                </option>
                            ))}
                        </select>
                        {bridges.length === 0 && (
                            <span className="muted small">
                                <Link className="text-link" to="/admin/bridges">
                                    {t('instruments.addBridgeFirst')}
                                </Link>
                            </span>
                        )}
                    </div>
                </div>
                <div className="field-grid">
                    <div className="field">
                        <label htmlFor="p-host">{t('printers.host')}</label>
                        <input id="p-host" className="input mono" value={form.host} onChange={set('host')} maxLength={255} placeholder="192.168.1.50" aria-describedby="p-host-help" required />
                        <span id="p-host-help" className="muted small">
                            {t('printers.hostHelp')}
                        </span>
                    </div>
                    <div className="field">
                        <label htmlFor="p-port">{t('printers.port')}</label>
                        <input id="p-port" className="input mono" type="number" min={1} max={65535} value={form.port} onChange={set('port')} required />
                    </div>
                </div>
                <div className="field">
                    <label htmlFor="p-dpi">{t('printers.dpi')}</label>
                    <select id="p-dpi" className="select" value={form.dpi} onChange={set('dpi')}>
                        {['203', '300'].map((d) => (
                            <option key={d} value={d}>
                                {t('printers.dpiOption', { dpi: d })}
                            </option>
                        ))}
                    </select>
                </div>
                <label className="check-line">
                    <input type="checkbox" checked={form.isDefault} onChange={set('isDefault')} />
                    <span>
                        <strong>{t('printers.isDefault')}</strong>
                        <span className="muted small block">{t('printers.isDefaultHelp')}</span>
                    </span>
                </label>
                <label className="check-line">
                    <input type="checkbox" checked={form.active} onChange={set('active')} />
                    <span>
                        <strong>{t('printers.active')}</strong>
                    </span>
                </label>
            </form>
        </Drawer>
    );
}
