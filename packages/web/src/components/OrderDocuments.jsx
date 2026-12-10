import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { attachmentUrl, errorMessage, fetchOrderDocuments, removeOrderDocument, uploadOrderDocument } from '../lib/api';
import { formatDateTime } from '../lib/lis';
import ReasonDrawer from './ReasonDrawer';
import { useToast } from './Toast';

const size = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

// PDF documents attached to an order: a referral, an outside lab's report.
export default function OrderDocuments({ order, isAdmin }) {
    const notify = useToast();
    const [docs, setDocs] = useState(null);
    const [panelCode, setPanelCode] = useState('');
    const [busy, setBusy] = useState(false);
    const [removing, setRemoving] = useState(null);
    const [showRemoved, setShowRemoved] = useState(false);
    const input = useRef(null);

    const load = useCallback(() => {
        fetchOrderDocuments(order.accession).then(setDocs, () => setDocs([]));
    }, [order.accession]);
    useEffect(load, [load]);

    const upload = async (file) => {
        if (!file) return;
        if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
            notify(t('documents.onlyPdf'), 'error');
            return;
        }
        setBusy(true);
        try {
            await uploadOrderDocument(order.accession, file, panelCode);
            notify(t('documents.added', { name: file.name }));
            load();
        } catch (err) {
            notify(err?.response?.status === 413 ? t('documents.tooLarge') : errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(false);
            if (input.current) input.current.value = '';
        }
    };

    const remove = async (reason) => {
        try {
            await removeOrderDocument(order.accession, removing._id, reason);
            notify(t('documents.removed', { name: removing.filename }));
            setRemoving(null);
            load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    const shown = (docs ?? []).filter((d) => showRemoved || !d.removed);
    const removedCount = (docs ?? []).filter((d) => d.removed).length;

    return (
        <section className="card table-card" aria-labelledby="sec-documents">
            <div className="card-head">
                <h2 id="sec-documents" className="card-title">
                    {t('documents.title')}
                </h2>
                {isAdmin && removedCount > 0 && (
                    <label className="check-line small">
                        <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} />
                        {t('documents.showRemoved', { count: removedCount })}
                    </label>
                )}
            </div>
            {docs && shown.length === 0 && <p className="empty">{t('documents.none')}</p>}
            {shown.length > 0 && (
                <table className="table">
                    <tbody>
                        {shown.map((d) => (
                            <tr key={d._id} className={d.removed ? 'row-error' : undefined}>
                                <td>
                                    {d.removed && !isAdmin ? (
                                        d.filename
                                    ) : (
                                        <a href={attachmentUrl(d._id)} className="attachment-link">
                                            {d.filename}
                                        </a>
                                    )}
                                    <span className="muted small">
                                        {' '}
                                        · {size(d.size)}
                                        {d.panelCode && ` · ${d.panelCode}`}
                                    </span>
                                    <div className="muted small">
                                        {t('documents.addedBy', { name: d.uploadedBy?.name ?? '', when: formatDateTime(d.uploadedAt) })}
                                        {d.removed && ` · ${t('documents.removedBy', { name: d.removed.by?.name ?? '', when: formatDateTime(d.removed.at), reason: d.removed.reason })}`}
                                    </div>
                                </td>
                                <td className="cell-action">
                                    {isAdmin && !d.removed && (
                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRemoving(d)}>
                                            {t('common.remove')}
                                        </button>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <div className="card-pad documents-add">
                {order.panels.length > 1 && (
                    <div className="field">
                        <label htmlFor="doc-panel">{t('documents.forTest')}</label>
                        <select id="doc-panel" className="select" value={panelCode} onChange={(e) => setPanelCode(e.target.value)}>
                            <option value="">{t('documents.wholeOrder')}</option>
                            {order.panels.map((p) => (
                                <option key={p.code} value={p.code}>
                                    {p.name}
                                </option>
                            ))}
                        </select>
                    </div>
                )}
                <div className="field">
                    <label htmlFor="doc-file">{t('documents.add')}</label>
                    <input id="doc-file" ref={input} type="file" className="input" accept="application/pdf,.pdf" disabled={busy} onChange={(e) => upload(e.target.files[0])} />
                    <span className="muted small">{t('documents.help')}</span>
                </div>
            </div>
            <ReasonDrawer
                request={removing}
                onClose={() => setRemoving(null)}
                onSubmit={remove}
                title={t('documents.removeTitle', { name: removing?.filename ?? '' })}
                subtitle={t('documents.removeHelp')}
                action={t('common.remove')}
                maxLength={300}
            />
        </section>
    );
}
