import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { t } from '../i18n';
import { createPatient, errorMessage, fetchPatients } from '../lib/api';
import { formatDay, patientInitials, patientName, sexLabel } from '../lib/lis';
import PatientForm from '../components/PatientForm';
import { useToast } from '../components/Toast';

export default function PatientsPage() {
    const navigate = useNavigate();
    const notify = useToast();
    const [query, setQuery] = useState('');
    const [state, setState] = useState({ loading: true, patients: [] });
    const [creating, setCreating] = useState(false);

    useEffect(() => {
        let live = true;
        const timer = setTimeout(
            () =>
                fetchPatients(query.trim())
                    .then((patients) => live && setState({ loading: false, patients }))
                    .catch(() => live && setState({ loading: false, patients: [] })),
            query ? 250 : 0,
        );
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [query]);

    const create = async (fields) => {
        try {
            const p = await createPatient(fields);
            notify(t('patient.created', { name: patientName(p) }));
            navigate(`/patients/${p._id}`);
        } catch (err) {
            if (err?.response?.data?.fields?.includes('mrn')) return { mrn: t('newOrder.mrnTaken') };
            notify(errorMessage(err, t('common.failed')), 'error');
        }
        return null;
    };

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('patients.title')}</h1>
                    <p className="page-lede">{t('patients.lede')}</p>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
                    {t('patient.new')}
                </button>
            </div>
            <div className="toolbar">
                <label className="search">
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                        <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                    <input type="search" placeholder={t('patient.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('patient.search')} />
                </label>
            </div>
            <div className="card table-card">
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>{t('order.patient')}</th>
                            <th>{t('patient.mrn')}</th>
                            <th>{t('patient.dob')}</th>
                            <th>{t('patient.sex')}</th>
                        </tr>
                    </thead>
                    <tbody>
                        {state.patients.map((p) => (
                            <tr key={p._id} className="row-clickable" onClick={() => navigate(`/patients/${p._id}`)}>
                                <td className="cell-primary">
                                    <div className="patient">
                                        <span className="avatar" aria-hidden="true">
                                            {patientInitials(p)}
                                        </span>
                                        <Link to={`/patients/${p._id}`} className="patient-name row-link" onClick={(e) => e.stopPropagation()}>
                                            {patientName(p)}
                                        </Link>
                                    </div>
                                </td>
                                <td className="mono cell-secondary">{p.mrn}</td>
                                <td className="cell-meta">{formatDay(p.dob)}</td>
                                <td className="cell-tertiary">{sexLabel(p.sex)}</td>
                            </tr>
                        ))}
                        {!state.loading && state.patients.length === 0 && (
                            <tr>
                                <td colSpan={4} className="empty">
                                    {query ? t('patient.noMatches') : t('patients.empty')}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
            <PatientForm open={creating} onClose={() => setCreating(false)} onSubmit={create} title={t('patient.new')} />
        </>
    );
}
