import { useEffect, useId, useState } from 'react';
import { t } from '../i18n';
import { fetchPatients } from '../lib/api';
import { ageText, formatDay, patientInitials, patientName, SEXES, sexLabel } from '../lib/lis';

export const EMPTY_PATIENT = { familyName: '', givenName: '', dob: '', sex: 'U', mrn: '', phone: '' };

// Find an existing patient or fill in a new one.
// value: { patient } for an existing one, { draft } for a new one, or null.
export default function PatientPicker({ value, onChange, errors = {} }) {
    const [query, setQuery] = useState('');
    const [results, setResults] = useState(null);
    const listId = useId();

    useEffect(() => {
        const q = query.trim();
        if (q.length < 2) {
            setResults(null);
            return undefined;
        }
        let live = true;
        const timer = setTimeout(() => {
            fetchPatients(q)
                .then((list) => live && setResults(list))
                .catch(() => live && setResults([]));
        }, 250);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [query]);

    if (value?.patient) {
        const p = value.patient;
        return (
            <div className="picked">
                <span className="avatar" aria-hidden="true">
                    {patientInitials(p)}
                </span>
                <div className="picked-text">
                    <div className="patient-name">{patientName(p)}</div>
                    <div className="muted small">
                        {[p.mrn, p.dob && `${formatDay(p.dob)} (${ageText(p.dob)})`, sexLabel(p.sex)].filter(Boolean).join(' · ')}
                    </div>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange(null)}>
                    {t('patient.change')}
                </button>
            </div>
        );
    }

    if (value?.draft) {
        const d = value.draft;
        const set = (k) => (e) => onChange({ draft: { ...d, [k]: e.target.value } });
        return (
            <div className="stack">
                <div className="field-grid">
                    <div className="field">
                        <label htmlFor="p-family">
                            {t('patient.familyName')} <span className="req">*</span>
                        </label>
                        <input id="p-family" className="input" value={d.familyName} onChange={set('familyName')} aria-invalid={Boolean(errors.familyName)} data-autofocus />
                        {errors.familyName && <span className="field-error">{errors.familyName}</span>}
                    </div>
                    <div className="field">
                        <label htmlFor="p-given">{t('patient.givenName')}</label>
                        <input id="p-given" className="input" value={d.givenName} onChange={set('givenName')} />
                    </div>
                    <div className="field">
                        <label htmlFor="p-dob">{t('patient.dob')}</label>
                        <input id="p-dob" type="date" className="input" value={d.dob} onChange={set('dob')} max={new Date().toISOString().slice(0, 10)} />
                    </div>
                    <div className="field">
                        <label htmlFor="p-sex">{t('patient.sex')}</label>
                        <select id="p-sex" className="select" value={d.sex} onChange={set('sex')}>
                            {SEXES.map((s) => (
                                <option key={s} value={s}>
                                    {sexLabel(s)}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div className="field">
                        <label htmlFor="p-mrn">{t('patient.mrn')}</label>
                        <input id="p-mrn" className="input" value={d.mrn} onChange={set('mrn')} placeholder={t('patient.mrnAuto')} aria-invalid={Boolean(errors.mrn)} />
                        {errors.mrn && <span className="field-error">{errors.mrn}</span>}
                    </div>
                    <div className="field">
                        <label htmlFor="p-phone">{t('patient.phone')}</label>
                        <input id="p-phone" className="input" type="tel" value={d.phone} onChange={set('phone')} />
                    </div>
                </div>
                <div>
                    <button type="button" className="link-btn" onClick={() => onChange(null)}>
                        {t('patient.searchInstead')}
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className="stack">
            <label className="search">
                <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" />
                    <path d="M20 20l-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                </svg>
                <input
                    type="search"
                    placeholder={t('patient.searchPlaceholder')}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    aria-label={t('patient.search')}
                    aria-controls={listId}
                    data-autofocus
                />
            </label>
            <ul id={listId} className="pick-list" aria-live="polite">
                {results?.map((p) => (
                    <li key={p._id}>
                        <button type="button" className="pick-item" onClick={() => onChange({ patient: p })}>
                            <span className="avatar" aria-hidden="true">
                                {patientInitials(p)}
                            </span>
                            <span className="picked-text">
                                <span className="patient-name">{patientName(p)}</span>
                                <span className="muted small">{[p.mrn, p.dob && formatDay(p.dob), sexLabel(p.sex)].filter(Boolean).join(' · ')}</span>
                            </span>
                        </button>
                    </li>
                ))}
                {results?.length === 0 && <li className="muted small pick-empty">{t('patient.noMatches')}</li>}
            </ul>
            {errors.patient && <span className="field-error">{errors.patient}</span>}
            <div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange({ draft: { ...EMPTY_PATIENT, familyName: query.trim() && !/\d/.test(query) ? query.trim() : '' } })}>
                    {t('patient.new')}
                </button>
            </div>
        </div>
    );
}
