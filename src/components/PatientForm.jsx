import { useEffect, useState } from 'react';
import { t } from '../i18n';
import { SEXES, sexLabel } from '../lib/lis';
import Drawer from './Drawer';

const EMPTY = { familyName: '', givenName: '', dob: '', sex: 'U', mrn: '', phone: '' };

// Create or edit a patient in a drawer. onSubmit returns field errors or null.
export default function PatientForm({ open, onClose, onSubmit, initial, title }) {
    const [fields, setFields] = useState(EMPTY);
    const [errors, setErrors] = useState({});
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (open) {
            setFields(initial ? Object.fromEntries(Object.keys(EMPTY).map((k) => [k, initial[k] ?? ''])) : EMPTY);
            setErrors({});
        }
    }, [open, initial]);

    const set = (k) => (e) => setFields((f) => ({ ...f, [k]: e.target.value }));

    const submit = async (e) => {
        e.preventDefault();
        if (!fields.familyName.trim()) return setErrors({ familyName: t('newOrder.familyNameRequired') });
        setBusy(true);
        const body = initial ? fields : Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== ''));
        const fieldErrors = await onSubmit(body);
        setBusy(false);
        if (fieldErrors) setErrors(fieldErrors);
    };

    return (
        <Drawer
            open={open}
            onClose={onClose}
            title={title}
            width={520}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button type="submit" form="patient-form" className="btn btn-primary" disabled={busy}>
                        {t('common.save')}
                    </button>
                </>
            }
        >
            <form id="patient-form" className="field-grid" onSubmit={submit} noValidate>
                <div className="field">
                    <label htmlFor="pf-family">
                        {t('patient.familyName')} <span className="req">*</span>
                    </label>
                    <input id="pf-family" className="input" value={fields.familyName} onChange={set('familyName')} aria-invalid={Boolean(errors.familyName)} data-autofocus />
                    {errors.familyName && <span className="field-error">{errors.familyName}</span>}
                </div>
                <div className="field">
                    <label htmlFor="pf-given">{t('patient.givenName')}</label>
                    <input id="pf-given" className="input" value={fields.givenName} onChange={set('givenName')} />
                </div>
                <div className="field">
                    <label htmlFor="pf-dob">{t('patient.dob')}</label>
                    <input id="pf-dob" type="date" className="input" value={fields.dob} onChange={set('dob')} max={new Date().toISOString().slice(0, 10)} />
                </div>
                <div className="field">
                    <label htmlFor="pf-sex">{t('patient.sex')}</label>
                    <select id="pf-sex" className="select" value={fields.sex} onChange={set('sex')}>
                        {SEXES.map((s) => (
                            <option key={s} value={s}>
                                {sexLabel(s)}
                            </option>
                        ))}
                    </select>
                </div>
                <div className="field">
                    <label htmlFor="pf-mrn">{t('patient.mrn')}</label>
                    <input id="pf-mrn" className="input" value={fields.mrn} onChange={set('mrn')} placeholder={initial ? undefined : t('patient.mrnAuto')} aria-invalid={Boolean(errors.mrn)} />
                    {errors.mrn && <span className="field-error">{errors.mrn}</span>}
                </div>
                <div className="field">
                    <label htmlFor="pf-phone">{t('patient.phone')}</label>
                    <input id="pf-phone" type="tel" className="input" value={fields.phone} onChange={set('phone')} />
                </div>
            </form>
        </Drawer>
    );
}
