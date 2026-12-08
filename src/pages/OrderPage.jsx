import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { t } from '../i18n';
import { cancelOrder, collectSpecimen, errorMessage, fetchOrder, receiveSpecimen, rejectSpecimen } from '../lib/api';
import { ageText, formatDateTime, formatDay, patientName, printedBarcode, sexLabel } from '../lib/lis';
import Drawer from '../components/Drawer';
import PanelTag from '../components/PanelTag';
import StatusBadge from '../components/StatusBadge';
import { useToast } from '../components/Toast';

export default function OrderPage() {
    const { accession } = useParams();
    const [params] = useSearchParams();
    const notify = useToast();
    const [detail, setDetail] = useState(null);
    const [error, setError] = useState(null);
    const [reasonFor, setReasonFor] = useState(null); // { kind: 'cancel' } or { kind: 'reject', specimen }
    const [busy, setBusy] = useState(null);

    const load = useCallback(() => {
        fetchOrder(accession)
            .then(setDetail)
            .catch((err) => setError(err?.response?.status === 404 ? 'notFound' : 'loadError'));
    }, [accession]);
    useEffect(load, [load]);

    if (error) {
        return (
            <div className="page-header">
                <div>
                    <h1>{t(`order.${error}`)}</h1>
                    <p className="page-lede">
                        <Link to="/">{t('order.backToWorklist')}</Link>
                    </p>
                </div>
            </div>
        );
    }
    if (!detail) return <p className="muted">{t('common.loading')}</p>;

    const { order, patient, specimens } = detail;
    const cancelled = order.status === 'cancelled';

    const act = async (specimen, action) => {
        setBusy(specimen._id);
        try {
            if (action === 'collect') await collectSpecimen(specimen._id);
            if (action === 'receive') await receiveSpecimen(specimen._id);
            notify(t(`specimen.${action}ed`, { barcode: printedBarcode(specimen.barcode) }));
            load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(null);
        }
    };

    const submitReason = async (reason) => {
        try {
            if (reasonFor.kind === 'cancel') {
                setDetail(await cancelOrder(order.accession, reason));
                notify(t('order.cancelled', { accession: order.accession }));
            } else {
                await rejectSpecimen(reasonFor.specimen._id, reason);
                notify(t('specimen.rejected', { barcode: printedBarcode(reasonFor.specimen.barcode) }));
                load();
            }
            setReasonFor(null);
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    return (
        <>
            <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                <Link to="/">{t('worklist.title')}</Link> <span aria-hidden="true">/</span> <span className="mono">{order.accession}</span>
            </nav>
            <div className="page-header">
                <div>
                    <h1 className="title-row">
                        <span>{t('order.title', { accession: order.accession })}</span>
                        <StatusBadge status={order.status} />
                        {order.priority === 'urgent' && <span className="urgent">{t('order.urgent')}</span>}
                    </h1>
                    <p className="page-lede">{t('order.orderedBy', { name: order.createdBy?.name ?? '—', when: formatDateTime(order.createdAt) })}</p>
                </div>
                <div className="header-actions">
                    {!cancelled && order.status !== 'completed' && (
                        <button type="button" className="btn btn-ghost" onClick={() => setReasonFor({ kind: 'cancel' })}>
                            {t('order.cancel')}
                        </button>
                    )}
                    {!cancelled && (
                        <Link to={`/print/labels/${order.accession}`} className="btn btn-primary">
                            {t('order.printLabels')}
                        </Link>
                    )}
                </div>
            </div>

            {params.get('created') && !cancelled && (
                <div className="banner banner-info" role="status">
                    {t('order.createdBanner')}
                    <Link to={`/print/labels/${order.accession}`} className="btn btn-primary btn-sm">
                        {t('order.printLabels')}
                    </Link>
                </div>
            )}
            {cancelled && (
                <div className="banner banner-neutral" role="status">
                    {t('order.cancelledBanner', { name: order.cancelledBy?.name ?? '—', when: formatDateTime(order.cancelledAt), reason: order.cancelReason })}
                </div>
            )}

            <div className="detail-grid">
                <section className="card card-pad" aria-labelledby="sec-patient">
                    <div className="card-title-row">
                        <h2 id="sec-patient" className="card-title">
                            {t('order.patient')}
                        </h2>
                        <Link to={`/patients/${patient._id}`} className="small">
                            {t('patient.open')}
                        </Link>
                    </div>
                    <p className="patient-name big-name">{patientName(patient)}</p>
                    <dl className="meta-grid">
                        <div>
                            <dt>{t('patient.mrn')}</dt>
                            <dd className="mono">{patient.mrn}</dd>
                        </div>
                        <div>
                            <dt>{t('patient.dob')}</dt>
                            <dd>
                                {formatDay(patient.dob)}
                                {patient.dob && <span className="muted"> ({ageText(patient.dob)})</span>}
                            </dd>
                        </div>
                        <div>
                            <dt>{t('patient.sex')}</dt>
                            <dd>{sexLabel(patient.sex)}</dd>
                        </div>
                    </dl>
                </section>

                <section className="card card-pad" aria-labelledby="sec-order">
                    <h2 id="sec-order" className="card-title">
                        {t('order.details')}
                    </h2>
                    <div className="tag-list">
                        {order.panels.map((p) => (
                            <PanelTag key={p.code} panel={p} />
                        ))}
                    </div>
                    <dl className="meta-grid">
                        <div>
                            <dt>{t('order.clinician')}</dt>
                            <dd>{order.clinician || '—'}</dd>
                        </div>
                        <div>
                            <dt>{t('order.priority')}</dt>
                            <dd>{t(`order.priority.${order.priority}`)}</dd>
                        </div>
                    </dl>
                    {order.notes && <p className="notes">{order.notes}</p>}
                </section>
            </div>

            <section className="card table-card" aria-labelledby="sec-specimens">
                <div className="card-head">
                    <h2 id="sec-specimens" className="card-title">
                        {t('order.specimens')}
                    </h2>
                </div>
                <table className="table table-stack table-stack-actions">
                    <thead>
                        <tr>
                            <th>{t('specimen.barcode')}</th>
                            <th>{t('specimen.container')}</th>
                            <th>{t('order.status')}</th>
                            <th className="hide-sm">{t('specimen.history')}</th>
                            <th aria-label={t('common.actions')} />
                        </tr>
                    </thead>
                    <tbody>
                        {specimens.map((s) => (
                            <tr key={s._id}>
                                <td className="cell-primary">
                                    <span className="mono">{printedBarcode(s.barcode)}</span>
                                </td>
                                <td className="cell-secondary">
                                    <div>{s.containerType}</div>
                                    <div className="muted small">{s.panelCodes.join(', ')}</div>
                                </td>
                                <td className="cell-tertiary">
                                    <StatusBadge status={s.status} />
                                </td>
                                <td className="hide-sm small">
                                    <SpecimenHistory specimen={s} />
                                </td>
                                <td className="cell-action">
                                    {!cancelled && (
                                        <div className="row-actions">
                                            {s.status === 'awaiting_collection' && (
                                                <button type="button" className="btn btn-ghost btn-sm" disabled={busy === s._id} onClick={() => act(s, 'collect')}>
                                                    {t('specimen.collect')}
                                                </button>
                                            )}
                                            {(s.status === 'awaiting_collection' || s.status === 'collected') && (
                                                <button type="button" className="btn btn-primary btn-sm" disabled={busy === s._id} onClick={() => act(s, 'receive')}>
                                                    {t('specimen.receive')}
                                                </button>
                                            )}
                                            {s.status !== 'rejected' && (
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReasonFor({ kind: 'reject', specimen: s })}>
                                                    {t('specimen.reject')}
                                                </button>
                                            )}
                                        </div>
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>

            <ReasonDrawer
                request={reasonFor}
                onClose={() => setReasonFor(null)}
                onSubmit={submitReason}
                title={reasonFor?.kind === 'cancel' ? t('order.cancelTitle', { accession: order.accession }) : t('specimen.rejectTitle')}
                subtitle={reasonFor?.kind === 'reject' ? `${printedBarcode(reasonFor.specimen.barcode)} · ${reasonFor.specimen.containerType}` : undefined}
                action={reasonFor?.kind === 'cancel' ? t('order.cancel') : t('specimen.reject')}
            />
        </>
    );
}

function SpecimenHistory({ specimen: s }) {
    const steps = [
        s.collectedAt && t('specimen.collectedBy', { name: s.collectedBy?.name ?? '—', when: formatDateTime(s.collectedAt) }),
        s.receivedAt && t('specimen.receivedBy', { name: s.receivedBy?.name ?? '—', when: formatDateTime(s.receivedAt) }),
        s.rejectedAt && t('specimen.rejectedBy', { name: s.rejectedBy?.name ?? '—', when: formatDateTime(s.rejectedAt), reason: s.rejectReason }),
        s.labelsPrinted > 0 && t('specimen.labelsPrinted', { count: s.labelsPrinted }),
    ].filter(Boolean);
    return steps.length ? (
        <ul className="history">
            {steps.map((line) => (
                <li key={line}>{line}</li>
            ))}
        </ul>
    ) : (
        <span className="muted">—</span>
    );
}

// Asks for the reason before cancelling an order or rejecting a specimen.
function ReasonDrawer({ request, onClose, onSubmit, title, subtitle, action }) {
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => setReason(''), [request]);

    const submit = async (e) => {
        e.preventDefault();
        if (!reason.trim()) return;
        setBusy(true);
        await onSubmit(reason.trim());
        setBusy(false);
    };

    return (
        <Drawer
            open={Boolean(request)}
            onClose={onClose}
            title={title}
            subtitle={subtitle}
            width={460}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.back')}
                    </button>
                    <button type="submit" form="reason-form" className="btn btn-danger" disabled={busy || !reason.trim()}>
                        {action}
                    </button>
                </>
            }
        >
            <form id="reason-form" className="stack" onSubmit={submit}>
                <div className="field">
                    <label htmlFor="reason">
                        {t('common.reason')} <span className="req">*</span>
                    </label>
                    <textarea id="reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} data-autofocus />
                </div>
            </form>
        </Drawer>
    );
}
