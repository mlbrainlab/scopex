import { useCallback, useEffect, useState } from 'react';
import { t } from '../i18n';
import { createFhirClient, errorMessage, fetchFhirClients, updateFhirClient } from '../lib/api';
import { formatDateTime } from '../lib/lis';
import { useToast } from '../components/Toast';
import Drawer from '../components/Drawer';

// Admin → FHIR clients: other systems (an EMR, a data warehouse) that read
// Scopex over FHIR R4. Each signs its token requests with its own private
// key (SMART Backend Services); Scopex keeps only the public keys.
export default function FhirClientsPage() {
    const notify = useToast();
    const [data, setData] = useState(null);
    const [error, setError] = useState(false);
    // The client being edited: {} for a new one.
    const [editing, setEditing] = useState(null);

    const load = useCallback(() => fetchFhirClients().then(setData, () => setError(true)), []);
    useEffect(() => {
        load();
    }, [load]);

    const copy = (text) => navigator.clipboard?.writeText(text).then(() => notify(t('fhir.copied')), () => {});

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('fhir.title')}</h1>
                    <p className="page-lede">{t('fhir.lede')}</p>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => setEditing({})} disabled={!data}>
                    {t('fhir.add')}
                </button>
            </div>

            {error && <p className="banner banner-error">{t('common.failed')}</p>}
            {!data && !error && <p className="muted">{t('common.loading')}</p>}
            {data && (
                <section className="card card-pad stack">
                    <div className="field">
                        <span className="label-like">{t('fhir.base')}</span>
                        <span>
                            <code className="mono small key-text">{data.fhirBase}</code>{' '}
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(data.fhirBase)}>
                                {t('fhir.copy')}
                            </button>
                        </span>
                    </div>
                    <div className="field">
                        <span className="label-like">{t('fhir.tokenUrl')}</span>
                        <span>
                            <code className="mono small key-text">{data.tokenUrl}</code>{' '}
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(data.tokenUrl)}>
                                {t('fhir.copy')}
                            </button>
                        </span>
                    </div>
                    <p className="muted small">{t('fhir.howTo')}</p>
                </section>
            )}
            {data?.clients.length === 0 && <p className="empty">{t('fhir.none')}</p>}
            {data?.clients.length > 0 && (
                <section className="card table-card">
                    <div className="table-scroll">
                        <table className="table table-cards">
                            <thead>
                                <tr>
                                    <th scope="col">{t('fhir.name')}</th>
                                    <th scope="col">{t('fhir.clientId')}</th>
                                    <th scope="col">{t('fhir.resources')}</th>
                                    <th scope="col">{t('fhir.lastToken')}</th>
                                    <th scope="col">
                                        <span className="visually-hidden">{t('common.actions')}</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {data.clients.map((c) => (
                                    <tr key={c._id} className={c.active ? undefined : 'row-muted'}>
                                        <td data-label={t('fhir.name')}>
                                            <strong>{c.name}</strong>
                                            {!c.active && <span className="muted small block">{t('fhir.off')}</span>}
                                        </td>
                                        <td data-label={t('fhir.clientId')}>
                                            <span>
                                                <code className="mono small key-text">{c.clientId}</code>{' '}
                                                <button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(c.clientId)} aria-label={t('fhir.copyId', { name: c.name })}>
                                                    {t('fhir.copy')}
                                                </button>
                                            </span>
                                        </td>
                                        <td data-label={t('fhir.resources')} className="small">
                                            {c.resources.join(', ')}
                                        </td>
                                        <td data-label={t('fhir.lastToken')} className="small">
                                            {c.lastTokenAt ? formatDateTime(c.lastTokenAt) : t('fhir.never')}
                                        </td>
                                        <td>
                                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(c)}>
                                                {t('common.edit')}
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}
            <ClientDrawer
                client={editing}
                resources={data?.resources ?? []}
                onClose={() => setEditing(null)}
                onSaved={async () => {
                    setEditing(null);
                    await load();
                }}
            />
        </>
    );
}

function ClientDrawer({ client, resources, onClose, onSaved }) {
    const notify = useToast();
    const isNew = client && !client._id;
    const [form, setForm] = useState({ name: '', jwks: '', resources: [], active: true });
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        if (!client) return;
        setForm(client._id ? { name: client.name, jwks: client.jwks, resources: client.resources, active: client.active } : { name: '', jwks: '', resources: [...resources], active: true });
    }, [client, resources]);

    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
    const toggle = (r) => setForm((f) => ({ ...f, resources: f.resources.includes(r) ? f.resources.filter((x) => x !== r) : [...f.resources, r] }));

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        const body = { name: form.name.trim(), jwks: form.jwks.trim(), resources: form.resources, active: form.active };
        try {
            if (isNew) await createFhirClient(body);
            else await updateFhirClient(client._id, body);
            notify(t('fhir.saved'));
            await onSaved();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        } finally {
            setBusy(false);
        }
    };

    return (
        <Drawer
            open={Boolean(client)}
            onClose={onClose}
            title={isNew ? t('fhir.add') : t('fhir.editTitle', { name: client?.name ?? '' })}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button type="submit" form="fhir-client-form" className="btn btn-primary" disabled={busy}>
                        {t('common.save')}
                    </button>
                </>
            }
        >
            <form id="fhir-client-form" className="stack" onSubmit={submit} noValidate>
                <div className="field">
                    <label htmlFor="f-name">{t('fhir.name')}</label>
                    <input id="f-name" className="input" value={form.name} onChange={set('name')} maxLength={80} placeholder={t('fhir.namePlaceholder')} data-autofocus required />
                </div>
                <div className="field">
                    <label htmlFor="f-jwks">{t('fhir.jwks')}</label>
                    <textarea id="f-jwks" className="input mono small" rows={8} value={form.jwks} onChange={set('jwks')} aria-describedby="f-jwks-help" spellCheck={false} required />
                    <span id="f-jwks-help" className="muted small">
                        {t('fhir.jwksHelp')}
                    </span>
                </div>
                <fieldset className="field">
                    <legend>{t('fhir.resources')}</legend>
                    {resources.map((r) => (
                        <label key={r} className="check-line">
                            <input type="checkbox" checked={form.resources.includes(r)} onChange={() => toggle(r)} />
                            <span>{r}</span>
                        </label>
                    ))}
                    <span className="muted small">{t('fhir.resourcesHelp')}</span>
                </fieldset>
                {!isNew && (
                    <label className="check-line">
                        <input type="checkbox" checked={form.active} onChange={set('active')} />
                        <span>
                            <strong>{t('fhir.active')}</strong>
                            <span className="muted small block">{t('fhir.activeHelp')}</span>
                        </span>
                    </label>
                )}
            </form>
        </Drawer>
    );
}
