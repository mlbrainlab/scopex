import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { t } from '../i18n';
import { errorMessage, fetchPatient, updatePatient } from '../lib/api';
import { ageText, formatDateTime, formatDay, patientName, sexLabel } from '../lib/lis';
import PanelTag from '../components/PanelTag';
import PatientForm from '../components/PatientForm';
import StatusBadge from '../components/StatusBadge';
import { useToast } from '../components/Toast';

export default function PatientPage() {
    const { id } = useParams();
    const navigate = useNavigate();
    const notify = useToast();
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    const [editing, setEditing] = useState(false);

    const load = useCallback(() => {
        fetchPatient(id)
            .then(setData)
            .catch(() => setError(true));
    }, [id]);
    useEffect(load, [load]);

    if (error) {
        return (
            <div className="page-header">
                <div>
                    <h1>{t('patient.notFound')}</h1>
                    <p className="page-lede">
                        <Link to="/patients">{t('patients.title')}</Link>
                    </p>
                </div>
            </div>
        );
    }
    if (!data) return <p className="muted">{t('common.loading')}</p>;
    const { patient, orders } = data;

    const save = async (fields) => {
        try {
            const updated = await updatePatient(patient._id, fields);
            setData((d) => ({ ...d, patient: updated }));
            setEditing(false);
            notify(t('patient.saved'));
        } catch (err) {
            if (err?.response?.data?.fields?.includes('mrn')) return { mrn: t('newOrder.mrnTaken') };
            notify(errorMessage(err, t('common.failed')), 'error');
        }
        return null;
    };

    return (
        <>
            <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                <Link to="/patients">{t('patients.title')}</Link> <span aria-hidden="true">/</span> <span>{patient.mrn}</span>
            </nav>
            <div className="page-header">
                <div>
                    <h1>{patientName(patient)}</h1>
                    <p className="page-lede">
                        {[patient.mrn, patient.dob && `${formatDay(patient.dob)} (${ageText(patient.dob)})`, sexLabel(patient.sex), patient.phone].filter(Boolean).join(' · ')}
                    </p>
                </div>
                <div className="header-actions">
                    <button type="button" className="btn btn-ghost" onClick={() => setEditing(true)}>
                        {t('common.edit')}
                    </button>
                    <Link to={`/orders/new?patient=${patient._id}`} className="btn btn-primary">
                        {t('worklist.newOrder')}
                    </Link>
                </div>
            </div>

            <section className="card table-card" aria-labelledby="sec-orders">
                <div className="card-head">
                    <h2 id="sec-orders" className="card-title">
                        {t('patient.orders')}
                    </h2>
                </div>
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>{t('order.accession')}</th>
                            <th>{t('order.tests')}</th>
                            <th>{t('order.ordered')}</th>
                            <th>{t('order.status')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {orders.map((o) => (
                            <tr key={o._id} className="row-clickable" onClick={() => navigate(`/orders/${o.accession}`)}>
                                <td className="cell-primary">
                                    <Link to={`/orders/${o.accession}`} className="mono row-link" onClick={(e) => e.stopPropagation()}>
                                        {o.accession}
                                    </Link>
                                </td>
                                <td className="cell-secondary">
                                    <div className="tag-list">
                                        {o.panels.map((p) => (
                                            <PanelTag key={p.code} panel={p} />
                                        ))}
                                    </div>
                                </td>
                                <td className="cell-meta nowrap">{formatDateTime(o.createdAt)}</td>
                                <td className="cell-tertiary">
                                    <StatusBadge status={o.status} />
                                </td>
                            </tr>
                        ))}
                        {orders.length === 0 && (
                            <tr>
                                <td colSpan={4} className="empty">
                                    {t('patient.noOrders')}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </section>
            <PatientForm open={editing} onClose={() => setEditing(false)} onSubmit={save} initial={patient} title={t('patient.edit')} />
        </>
    );
}
