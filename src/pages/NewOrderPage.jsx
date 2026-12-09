import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { t } from '../i18n';
import { createOrder, errorMessage, fetchPanels, fetchPatient } from '../lib/api';
import { panelColor } from '../lib/lis';
import PatientPicker from '../components/PatientPicker';
import { useToast } from '../components/Toast';

export default function NewOrderPage() {
    const navigate = useNavigate();
    const notify = useToast();
    const [panels, setPanels] = useState(null);
    const [patient, setPatient] = useState(null);
    const [picked, setPicked] = useState([]);
    const [clinician, setClinician] = useState('');
    const [priority, setPriority] = useState('routine');
    const [notes, setNotes] = useState('');
    const [errors, setErrors] = useState({});
    const [busy, setBusy] = useState(false);

    const [params] = useSearchParams();
    const preselect = params.get('patient');
    useEffect(() => {
        if (preselect) fetchPatient(preselect).then((d) => setPatient({ patient: d.patient }), () => {});
    }, [preselect]);

    useEffect(() => {
        fetchPanels()
            .then((list) => setPanels(list.filter((p) => p.active)))
            .catch(() => setPanels([]));
    }, []);

    const toggle = (code) => setPicked((list) => (list.includes(code) ? list.filter((c) => c !== code) : [...list, code]));

    const submit = async (e) => {
        e.preventDefault();
        const next = {};
        if (!patient) next.patient = t('newOrder.pickPatient');
        if (patient?.draft && !patient.draft.familyName.trim()) next.familyName = t('newOrder.familyNameRequired');
        if (!picked.length) next.panels = t('newOrder.pickTests');
        setErrors(next);
        if (Object.keys(next).length) return;

        const body = { panels: picked, clinician, priority, notes };
        if (patient.patient) body.patientId = patient.patient._id;
        else body.patient = Object.fromEntries(Object.entries(patient.draft).filter(([, v]) => v !== ''));
        setBusy(true);
        try {
            const created = await createOrder(body);
            notify(t('newOrder.created', { accession: created.order.accession }));
            navigate(`/orders/${created.order.accession}?created=1`);
        } catch (err) {
            const fields = err?.response?.data?.fields ?? [];
            if (fields.includes('mrn')) setErrors({ mrn: t('newOrder.mrnTaken') });
            else notify(errorMessage(err, t('newOrder.failed')), 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <form onSubmit={submit} noValidate>
            <div className="page-header">
                <div>
                    <h1>{t('newOrder.title')}</h1>
                    <p className="page-lede">{t('newOrder.lede')}</p>
                </div>
            </div>

            <div className="form-columns">
                <section className="card card-pad" aria-labelledby="sec-patient">
                    <h2 id="sec-patient" className="card-title">
                        {t('order.patient')}
                    </h2>
                    <PatientPicker value={patient} onChange={setPatient} errors={errors} />
                </section>

                <section className="card card-pad" aria-labelledby="sec-tests">
                    <h2 id="sec-tests" className="card-title">
                        {t('order.tests')}
                    </h2>
                    {panels === null && <p className="muted">{t('common.loading')}</p>}
                    {panels?.length === 0 && (
                        <p className="muted">
                            {t('newOrder.noPanels')} <Link to="/admin/catalogue">{t('nav.catalogue')}</Link>
                        </p>
                    )}
                    <fieldset className="check-grid" aria-describedby={errors.panels ? 'panels-error' : undefined}>
                        <legend className="visually-hidden">{t('order.tests')}</legend>
                        {panels?.map((p) => (
                            <label key={p.code} className={picked.includes(p.code) ? 'check-card selected' : 'check-card'}>
                                <input type="checkbox" checked={picked.includes(p.code)} onChange={() => toggle(p.code)} />
                                <span className="template-dot" style={{ background: panelColor(p.color) }} aria-hidden="true" />
                                <span className="check-text">
                                    <span className="check-name">{p.name}</span>
                                    <span className="muted small">
                                        {p.code} · {p.containerType}
                                    </span>
                                </span>
                            </label>
                        ))}
                    </fieldset>
                    {errors.panels && (
                        <span id="panels-error" className="field-error">
                            {errors.panels}
                        </span>
                    )}

                    <div className="field-grid order-fields">
                        <div className="field">
                            <label htmlFor="o-clinician">{t('order.clinician')}</label>
                            <input id="o-clinician" className="input" value={clinician} onChange={(e) => setClinician(e.target.value)} />
                        </div>
                        <fieldset className="field">
                            <legend>{t('order.priority')}</legend>
                            <div className="segmented">
                                {['routine', 'urgent'].map((p) => (
                                    <label key={p} className={priority === p ? 'selected' : undefined}>
                                        <input type="radio" name="priority" value={p} checked={priority === p} onChange={() => setPriority(p)} />
                                        {t(`order.priority.${p}`)}
                                    </label>
                                ))}
                            </div>
                        </fieldset>
                        <div className="field field-wide">
                            <label htmlFor="o-notes">{t('order.notes')}</label>
                            <textarea id="o-notes" className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
                        </div>
                    </div>
                </section>
            </div>

            <div className="form-actions">
                <Link to="/" className="btn btn-ghost">
                    {t('common.cancel')}
                </Link>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                    {busy ? t('newOrder.creating') : t('newOrder.create')}
                </button>
            </div>
        </form>
    );
}
