import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '../i18n';
import { createEndpoint, errorMessage, fetchBridges, fetchDeliveries, fetchEndpoints, fetchMessages, fetchPanels, reprocessMessage, resendDelivery, resendEndpoint, stopDelivery, updateEndpoint } from '../lib/api';
import { authClient } from '../lib/auth';
import { formatDateTime } from '../lib/lis';
import StatusBadge, { CONNECTION_TONES, DELIVERY_TONES, MESSAGE_TONES } from '../components/StatusBadge';
import Drawer from '../components/Drawer';
import { useToast } from '../components/Toast';

// EMR interfaces: hospital systems that send orders through a lab bridge
// and get released results back; the orders from them that couldn't be
// placed, and the results that didn't arrive. Everyone sees them; admins
// set them up, process messages again and send results again.
export default function InterfacesPage() {
    const notify = useToast();
    const { data: session } = authClient.useSession();
    const isAdmin = session?.user.role === 'admin';
    const [endpoints, setEndpoints] = useState(null);
    const [waiting, setWaiting] = useState([]);
    const [undelivered, setUndelivered] = useState([]);
    const [error, setError] = useState(false);
    const [editing, setEditing] = useState(null);

    const load = useCallback(
        () =>
            Promise.all([fetchEndpoints(), fetchMessages({ open: 'true' }), fetchDeliveries()]).then(([e, m, d]) => {
                setEndpoints(e);
                setWaiting(m.messages);
                setUndelivered(d);
            }, () => setError(true)),
        [],
    );
    useEffect(() => {
        load();
    }, [load]);

    const reprocess = async (m) => {
        try {
            const res = await reprocessMessage(m._id);
            notify(res.problem ? res.problem.reason : t('messages.reprocessed'), res.problem ? 'error' : undefined);
            window.dispatchEvent(new Event('scopex:unmatched'));
            await load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    // Send again, stop, or send all of an interface's again: then reload.
    const act = async (call, done) => {
        try {
            const res = await call();
            notify(typeof done === 'function' ? done(res) : done);
            await load();
        } catch (err) {
            notify(errorMessage(err, t('common.failed')), 'error');
        }
    };

    return (
        <>
            <div className="page-header">
                <div>
                    <nav className="crumbs" aria-label={t('common.breadcrumb')}>
                        <Link to="/instruments">{t('nav.instruments')}</Link>
                    </nav>
                    <h1>{t('interfaces.title')}</h1>
                    <p className="page-lede">{t('interfaces.lede')}</p>
                </div>
                <div className="header-actions">
                    <Link to="/messages?channel=mllp" className="btn btn-ghost">
                        {t('nav.messages')}
                    </Link>
                    {isAdmin && (
                        <button type="button" className="btn btn-primary" onClick={() => setEditing({})}>
                            {t('interfaces.add')}
                        </button>
                    )}
                </div>
            </div>

            {error && <p className="banner banner-error">{t('common.failed')}</p>}
            {!endpoints && !error && <p className="muted">{t('common.loading')}</p>}
            {endpoints?.length === 0 && (
                <p className="empty">
                    {t('interfaces.none')} {isAdmin && t('interfaces.noneAdmin')}
                </p>
            )}
            {endpoints?.length > 0 && (
                <section className="card table-card">
                    <div className="table-scroll">
                        <table className="table table-cards">
                            <thead>
                                <tr>
                                    <th scope="col">{t('interfaces.name')}</th>
                                    <th scope="col">{t('interfaces.connection')}</th>
                                    <th scope="col">{t('interfaces.ordersIn')}</th>
                                    <th scope="col">{t('interfaces.resultsOut')}</th>
                                    <th scope="col">{t('interfaces.bridge')}</th>
                                    {isAdmin && (
                                        <th scope="col">
                                            <span className="visually-hidden">{t('common.actions')}</span>
                                        </th>
                                    )}
                                </tr>
                            </thead>
                            <tbody>
                                {endpoints.map((e) => (
                                    <tr key={e._id} className={e.active ? undefined : 'row-muted'}>
                                        <td data-label={t('interfaces.name')}>
                                            <strong>{e.name}</strong>
                                            {e.problems > 0 && (
                                                <Link className="text-link small block" to={`/messages?open=true&endpoint=${e._id}`}>
                                                    {t('interfaces.problems', { count: e.problems })}
                                                </Link>
                                            )}
                                        </td>
                                        <td data-label={t('interfaces.connection')}>{connectionOf(e)}</td>
                                        <td data-label={t('interfaces.ordersIn')} className="small mono">
                                            {e.ordersIn?.enabled ? `${e.ordersIn.host || '*'}:${e.ordersIn.port}` : t('interfaces.ordersOff')}
                                            {e.ordersIn?.enabled && <span className="muted block">{e.ordersIn.allowFrom?.length ? e.ordersIn.allowFrom.join(', ') : t('interfaces.anyAddress')}</span>}
                                        </td>
                                        <td data-label={t('interfaces.resultsOut')} className="small">
                                            {resultsOutOf(e)}
                                        </td>
                                        <td data-label={t('interfaces.bridge')} className="small">
                                            {e.bridgeName}
                                        </td>
                                        {isAdmin && (
                                            <td>
                                                <div className="row-actions">
                                                    {e.undelivered > 0 && (
                                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(() => resendEndpoint(e._id), (r) => t('interfaces.resentAll', { count: r.queued }))}>
                                                            {t('interfaces.resendAll')}
                                                        </button>
                                                    )}
                                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(e)}>
                                                        {t('common.edit')}
                                                    </button>
                                                </div>
                                            </td>
                                        )}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>
            )}

            <section className="stack-sm section-gap">
                <h2 className="section-title">{t('interfaces.waitingTitle')}</h2>
                <p className="muted small">{t('interfaces.waitingLede')}</p>
                {waiting.length === 0 ? (
                    <p className="empty">{t('interfaces.waitingNone')}</p>
                ) : (
                    <div className="card table-card">
                        <div className="table-scroll">
                            <table className="table table-cards">
                                <thead>
                                    <tr>
                                        <th scope="col">{t('interfaces.received')}</th>
                                        <th scope="col">{t('interfaces.from')}</th>
                                        <th scope="col">{t('interfaces.placers')}</th>
                                        <th scope="col">{t('interfaces.reason')}</th>
                                        {isAdmin && (
                                            <th scope="col">
                                                <span className="visually-hidden">{t('common.actions')}</span>
                                            </th>
                                        )}
                                    </tr>
                                </thead>
                                <tbody>
                                    {waiting.map((m) => (
                                        <tr key={m._id}>
                                            <td data-label={t('interfaces.received')} className="small nowrap">
                                                <Link className="text-link" to={`/messages/${m._id}`}>
                                                    {formatDateTime(m.createdAt)}
                                                </Link>
                                                <span className="block">
                                                    <StatusBadge status={m.status} prefix="emrStatus" tones={MESSAGE_TONES} />
                                                </span>
                                            </td>
                                            <td data-label={t('interfaces.from')} className="small">
                                                {m.endpointName || '—'}
                                            </td>
                                            <td data-label={t('interfaces.placers')} className="small mono">
                                                {(m.specimenIds ?? []).join(', ') || '—'}
                                            </td>
                                            <td data-label={t('interfaces.reason')} className="small">
                                                {m.reason}
                                            </td>
                                            {isAdmin && (
                                                <td>
                                                    <div className="row-actions">
                                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => reprocess(m)}>
                                                            {t('messages.reprocess')}
                                                        </button>
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </section>

            <section className="stack-sm section-gap" id="undelivered">
                <h2 className="section-title">{t('interfaces.undeliveredTitle')}</h2>
                <p className="muted small">{t('interfaces.undeliveredLede')}</p>
                {undelivered.length === 0 ? (
                    <p className="empty">{t('interfaces.undeliveredNone')}</p>
                ) : (
                    <div className="card table-card">
                        <div className="table-scroll">
                            <table className="table table-cards">
                                <thead>
                                    <tr>
                                        <th scope="col">{t('interfaces.when')}</th>
                                        <th scope="col">{t('interfaces.from')}</th>
                                        <th scope="col">{t('interfaces.test')}</th>
                                        <th scope="col">{t('interfaces.reason')}</th>
                                        {isAdmin && (
                                            <th scope="col">
                                                <span className="visually-hidden">{t('common.actions')}</span>
                                            </th>
                                        )}
                                    </tr>
                                </thead>
                                <tbody>
                                    {undelivered.map((d) => (
                                        <tr key={d._id}>
                                            <td data-label={t('interfaces.when')} className="small nowrap">
                                                {formatDateTime(d.failedAt ?? d.queuedAt)}
                                                <span className="block">
                                                    <StatusBadge status={d.status} prefix="deliveryStatus" tones={DELIVERY_TONES} />
                                                </span>
                                            </td>
                                            <td data-label={t('interfaces.from')} className="small">
                                                {d.endpointName || '—'}
                                            </td>
                                            <td data-label={t('interfaces.test')} className="small">
                                                <Link className="text-link mono" to={`/orders/${d.accession}`}>
                                                    {d.accession}
                                                </Link>{' '}
                                                · {d.panel}
                                                {d.version > 1 && <span className="muted"> · {t('delivery.version', { n: d.version })}</span>}
                                            </td>
                                            <td data-label={t('interfaces.reason')} className="small">
                                                {d.lastError}
                                                {d.ackCode && <span className="mono"> ({d.ackCode})</span>}
                                                {/* With an HL7 code, the EMR's words; without, the bridge's (an SFTP server or folder that refused). */}
                                                {d.emrText && <span className="muted block">{t(d.ackCode ? 'interfaces.emrSaid' : 'interfaces.bridgeSaid', { text: d.emrText })}</span>}
                                            </td>
                                            {isAdmin && (
                                                <td>
                                                    <div className="row-actions">
                                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(() => resendDelivery(d._id), t('delivery.resent'))}>
                                                            {t('delivery.resend')}
                                                        </button>
                                                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => act(() => stopDelivery(d._id), t('delivery.stopped'))}>
                                                            {t('delivery.stop')}
                                                        </button>
                                                    </div>
                                                </td>
                                            )}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </section>

            <EndpointDrawer
                endpoint={editing}
                onClose={() => setEditing(null)}
                onSaved={async () => {
                    setEditing(null);
                    await load();
                }}
            />
        </>
    );
}

function connectionOf(e) {
    if (!e.active) return <span className="muted small">{t('interfaces.inactive')}</span>;
    if (e.bridgeRevoked) return <span className="muted small">{t('interfaces.bridgeRemoved')}</span>;
    if (e.bridgeOutdated) return <span className="text-warning small">{t('interfaces.bridgeOld')}</span>;
    if (!e.ordersIn?.enabled) return <span className="muted small">{e.resultsOut?.enabled ? t('interfaces.resultsOnly') : t('interfaces.ordersOff')}</span>;
    const state = e.connection?.state ?? 'unknown';
    return (
        <>
            <StatusBadge status={state} prefix="emrConnection" tones={CONNECTION_TONES} />
            {e.connection?.detail && <span className="muted small block">{e.connection.detail}</span>}
        </>
    );
}

// Where an SFTP server is, who the bridge logs in as, and which server to
// trust; with the bridge's public key to add on the server.
function SftpFields({ form, set, bridge }) {
    const [copied, setCopied] = useState(false);
    const copy = () =>
        navigator.clipboard?.writeText(bridge.sshKey).then(
            () => setCopied(true),
            () => {},
        );
    return (
        <>
            <div className="field-grid">
                <div className="field">
                    <label htmlFor="e-out-host">{t('interfaces.sftpHost')}</label>
                    <input id="e-out-host" className="input mono" value={form.outHost} onChange={set('outHost')} maxLength={255} required />
                </div>
                <div className="field">
                    <label htmlFor="e-out-port">{t('interfaces.sftpPort')}</label>
                    <input id="e-out-port" className="input mono" type="number" min={1} max={65535} value={form.outPort} onChange={set('outPort')} placeholder="22" />
                </div>
            </div>
            <div className="field-grid">
                <div className="field">
                    <label htmlFor="e-out-user">{t('interfaces.sftpUser')}</label>
                    <input id="e-out-user" className="input mono" value={form.outUser} onChange={set('outUser')} maxLength={64} autoComplete="off" required />
                </div>
                <div className="field">
                    <label htmlFor="e-out-folder">{t('interfaces.outFolder')}</label>
                    <input id="e-out-folder" className="input mono" value={form.outFolder} onChange={set('outFolder')} maxLength={520} placeholder="/inbox/lab" aria-describedby="e-out-folder-help" required />
                </div>
            </div>
            <span id="e-out-folder-help" className="muted small">
                {t('interfaces.sftpFolderHelp')}
            </span>
            <div className="field">
                <label htmlFor="e-out-hostkey">{t('interfaces.sftpHostKey')}</label>
                <input id="e-out-hostkey" className="input mono" value={form.outHostKey} onChange={set('outHostKey')} maxLength={60} placeholder="SHA256:…" aria-describedby="e-out-hostkey-help" autoComplete="off" required />
                <span id="e-out-hostkey-help" className="muted small">
                    {t('interfaces.sftpHostKeyHelp')}
                </span>
            </div>
            <div className="field">
                <span className="label-like">{t('interfaces.sftpBridgeKey')}</span>
                {bridge?.sshKey ? (
                    <>
                        <code className="mono small block key-text">{bridge.sshKey}</code>
                        <span>
                            <button type="button" className="btn btn-ghost btn-sm" onClick={copy}>
                                {copied ? t('interfaces.sftpCopied') : t('interfaces.sftpCopy')}
                            </button>
                        </span>
                    </>
                ) : (
                    <span className="muted small">{t('interfaces.sftpNoKey')}</span>
                )}
                <span className="muted small">{t('interfaces.sftpBridgeKeyHelp')}</span>
            </div>
        </>
    );
}

function resultsOutOf(e) {
    const out = e.resultsOut;
    if (!out?.enabled) return <span className="muted">{t('interfaces.resultsOff')}</span>;
    // One element: the phone layout gives each child of a cell a grid cell of its own.
    return (
        <div>
            <span className="mono block">{out.kind === 'file' ? t('interfaces.toFolder', { folder: out.folder }) : out.kind === 'sftp' ? `sftp://${out.username}@${out.host}:${out.port}${out.folder.startsWith('/') ? '' : '/~/'}${out.folder}` : `${out.host}:${out.port}`}</span>
            <span className="muted block">{out.scope === 'all' ? t('interfaces.scopeAll') : t('interfaces.scopeOrdered')}</span>
            {e.waiting > 0 && <span className="block">{t('interfaces.waitingSend', { count: e.waiting, since: formatDateTime(e.oldestWaitingAt) })}</span>}
            {e.undelivered > 0 && (
                <a className="text-link block" href="#undelivered">
                    {t('interfaces.undelivered', { count: e.undelivered })}
                </a>
            )}
        </div>
    );
}

const blank = {
    name: '',
    bridge: '',
    senderApp: '',
    senderFacility: '',
    enabled: true,
    host: '',
    port: '',
    allowFrom: '',
    outEnabled: false,
    outKind: 'mllp',
    outHost: '',
    outPort: '',
    outFolder: '',
    outUser: '',
    outHostKey: '',
    outScope: 'ordered',
    codeMap: [],
    active: true,
};

function EndpointDrawer({ endpoint, onClose, onSaved }) {
    const notify = useToast();
    const [form, setForm] = useState(blank);
    const [bridges, setBridges] = useState([]);
    const [panels, setPanels] = useState([]);
    const [busy, setBusy] = useState(false);
    const isNew = !endpoint?._id;

    useEffect(() => {
        if (!endpoint) return;
        fetchBridges().then((list) => setBridges(list.filter((b) => !b.revokedAt)), () => {});
        fetchPanels().then(setPanels, () => {});
        setForm(
            endpoint._id
                ? {
                      name: endpoint.name,
                      bridge: String(endpoint.bridge),
                      senderApp: endpoint.senderApp ?? '',
                      senderFacility: endpoint.senderFacility ?? '',
                      enabled: Boolean(endpoint.ordersIn?.enabled),
                      host: endpoint.ordersIn?.host ?? '',
                      port: endpoint.ordersIn?.port ? String(endpoint.ordersIn.port) : '',
                      allowFrom: (endpoint.ordersIn?.allowFrom ?? []).join(', '),
                      outEnabled: Boolean(endpoint.resultsOut?.enabled),
                      outKind: endpoint.resultsOut?.kind ?? 'mllp',
                      outHost: endpoint.resultsOut?.host ?? '',
                      outPort: endpoint.resultsOut?.port ? String(endpoint.resultsOut.port) : '',
                      outFolder: endpoint.resultsOut?.folder ?? '',
                      outUser: endpoint.resultsOut?.username ?? '',
                      outHostKey: endpoint.resultsOut?.hostKey ?? '',
                      outScope: endpoint.resultsOut?.scope ?? 'ordered',
                      codeMap: (endpoint.codeMap ?? []).map((c) => ({ ...c })),
                      active: endpoint.active,
                  }
                : blank,
        );
    }, [endpoint]);

    const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
    const setRow = (i, k) => (e) => setForm((f) => ({ ...f, codeMap: f.codeMap.map((row, j) => (j === i ? { ...row, [k]: e.target.value } : row)) }));

    const submit = async (e) => {
        e.preventDefault();
        setBusy(true);
        const body = {
            name: form.name.trim(),
            bridge: form.bridge,
            senderApp: form.senderApp.trim(),
            senderFacility: form.senderFacility.trim(),
            ordersIn: {
                enabled: form.enabled,
                host: form.host.trim(),
                ...(form.port ? { port: Number(form.port) } : {}),
                allowFrom: form.allowFrom
                    .split(/[\s,]+/)
                    .map((x) => x.trim())
                    .filter(Boolean),
            },
            resultsOut: {
                enabled: form.outEnabled,
                kind: form.outKind,
                host: form.outHost.trim(),
                ...(form.outPort ? { port: Number(form.outPort) } : {}),
                folder: form.outFolder.trim(),
                username: form.outUser.trim(),
                hostKey: form.outHostKey.trim(),
                scope: form.outScope,
            },
            codeMap: form.codeMap.filter((r) => r.code.trim() || r.panel).map((r) => ({ code: r.code.trim(), panel: r.panel })),
            active: form.active,
        };
        try {
            if (isNew) await createEndpoint(body);
            else await updateEndpoint(endpoint._id, body);
            notify(t('interfaces.saved'));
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
            open={Boolean(endpoint)}
            onClose={onClose}
            title={isNew ? t('interfaces.add') : t('interfaces.editTitle', { name: endpoint?.name ?? '' })}
            footer={
                <>
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button type="submit" form="endpoint-form" className="btn btn-primary" disabled={busy}>
                        {t('common.save')}
                    </button>
                </>
            }
        >
            <form id="endpoint-form" className="stack" onSubmit={submit} noValidate>
                <div className="field-grid">
                    <div className="field">
                        <label htmlFor="e-name">{t('interfaces.name')}</label>
                        <input id="e-name" className="input" value={form.name} onChange={set('name')} maxLength={80} placeholder={t('interfaces.namePlaceholder')} data-autofocus required />
                    </div>
                    <div className="field">
                        <label htmlFor="e-bridge">{t('interfaces.bridge')}</label>
                        <select id="e-bridge" className="select" value={form.bridge} onChange={set('bridge')} required>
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

                <label className="check-line">
                    <input type="checkbox" checked={form.enabled} onChange={set('enabled')} />
                    <span>
                        <strong>{t('interfaces.enableOrdersIn')}</strong>
                    </span>
                </label>
                {form.enabled && (
                    <>
                        <div className="field-grid">
                            <div className="field">
                                <label htmlFor="e-port">{t('interfaces.port')}</label>
                                <input id="e-port" className="input mono" type="number" min={1} max={65535} value={form.port} onChange={set('port')} aria-describedby="e-port-help" required />
                                <span id="e-port-help" className="muted small">
                                    {t('interfaces.portHelp')}
                                </span>
                            </div>
                            <div className="field">
                                <label htmlFor="e-host">{t('interfaces.host')}</label>
                                <input id="e-host" className="input mono" value={form.host} onChange={set('host')} maxLength={255} aria-describedby="e-host-help" />
                                <span id="e-host-help" className="muted small">
                                    {t('interfaces.hostHelp')}
                                </span>
                            </div>
                        </div>
                        <div className="field">
                            <label htmlFor="e-allow">{t('interfaces.allowFrom')}</label>
                            <input id="e-allow" className="input mono" value={form.allowFrom} onChange={set('allowFrom')} placeholder="10.0.0.20" aria-describedby="e-allow-help" />
                            <span id="e-allow-help" className="muted small">
                                {t('interfaces.allowFromHelp')}
                            </span>
                        </div>
                    </>
                )}

                <label className="check-line">
                    <input type="checkbox" checked={form.outEnabled} onChange={set('outEnabled')} />
                    <span>
                        <strong>{t('interfaces.enableResultsOut')}</strong>
                    </span>
                </label>
                {form.outEnabled && (
                    <>
                        <p className="muted small">{t('interfaces.outNote')}</p>
                        <div className="field-grid">
                            <div className="field">
                                <label htmlFor="e-out-kind">{t('interfaces.outKind')}</label>
                                <select id="e-out-kind" className="select" value={form.outKind} onChange={set('outKind')}>
                                    <option value="mllp">{t('interfaces.outKind.mllp')}</option>
                                    <option value="file">{t('interfaces.outKind.file')}</option>
                                    <option value="sftp">{t('interfaces.outKind.sftp')}</option>
                                </select>
                            </div>
                            <div className="field">
                                <label htmlFor="e-out-scope">{t('interfaces.outScope')}</label>
                                <select id="e-out-scope" className="select" value={form.outScope} onChange={set('outScope')} aria-describedby="e-out-scope-help">
                                    <option value="ordered">{t('interfaces.scopeOrdered')}</option>
                                    <option value="all">{t('interfaces.scopeAll')}</option>
                                </select>
                            </div>
                        </div>
                        <span id="e-out-scope-help" className="muted small">
                            {t('interfaces.outScopeHelp')}
                        </span>
                        {form.outKind === 'sftp' ? (
                            <SftpFields form={form} set={set} bridge={bridges.find((b) => b._id === form.bridge)} />
                        ) : form.outKind === 'mllp' ? (
                            <div className="field-grid">
                                <div className="field">
                                    <label htmlFor="e-out-host">{t('interfaces.outHost')}</label>
                                    <input id="e-out-host" className="input mono" value={form.outHost} onChange={set('outHost')} maxLength={255} aria-describedby="e-out-host-help" required />
                                    <span id="e-out-host-help" className="muted small">
                                        {t('interfaces.outHostHelp')}
                                    </span>
                                </div>
                                <div className="field">
                                    <label htmlFor="e-out-port">{t('interfaces.outPort')}</label>
                                    <input id="e-out-port" className="input mono" type="number" min={1} max={65535} value={form.outPort} onChange={set('outPort')} required />
                                </div>
                            </div>
                        ) : (
                            <div className="field">
                                <label htmlFor="e-out-folder">{t('interfaces.outFolder')}</label>
                                <input id="e-out-folder" className="input mono" value={form.outFolder} onChange={set('outFolder')} maxLength={330} placeholder="his/results" aria-describedby="e-out-folder-help" required />
                                <span id="e-out-folder-help" className="muted small">
                                    {t('interfaces.outFolderHelp')}
                                </span>
                            </div>
                        )}
                    </>
                )}

                <div className="field-grid">
                    <div className="field">
                        <label htmlFor="e-app">{t('interfaces.senderApp')}</label>
                        <input id="e-app" className="input mono" value={form.senderApp} onChange={set('senderApp')} maxLength={180} aria-describedby="e-sender-help" />
                    </div>
                    <div className="field">
                        <label htmlFor="e-facility">{t('interfaces.senderFacility')}</label>
                        <input id="e-facility" className="input mono" value={form.senderFacility} onChange={set('senderFacility')} maxLength={180} aria-describedby="e-sender-help" />
                    </div>
                </div>
                <span id="e-sender-help" className="muted small">
                    {t('interfaces.senderHelp')}
                </span>

                <section className="stack-sm" aria-labelledby="emr-code-title">
                    <h3 id="emr-code-title" className="section-title">
                        {t('interfaces.codeMap')}
                    </h3>
                    <p className="muted small">{t('interfaces.codeMapHelp')}</p>
                    {form.codeMap.length > 0 && (
                        <table className="table code-map table-cards">
                            <thead>
                                <tr>
                                    <th scope="col">{t('interfaces.code')}</th>
                                    <th scope="col">{t('interfaces.test')}</th>
                                    <th scope="col">
                                        <span className="visually-hidden">{t('common.actions')}</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {form.codeMap.map((row, i) => (
                                    <tr key={i}>
                                        <td data-label={t('interfaces.code')}>
                                            <input className="input mono" value={row.code} onChange={setRow(i, 'code')} aria-label={t('interfaces.code')} maxLength={80} />
                                        </td>
                                        <td data-label={t('interfaces.test')}>
                                            <select className="select" value={row.panel} onChange={setRow(i, 'panel')} aria-label={t('interfaces.test')}>
                                                <option value="">{t('common.choose')}</option>
                                                {panels.map((p) => (
                                                    <option key={p.code} value={p.code}>
                                                        {p.code} · {p.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </td>
                                        <td>
                                            <button
                                                type="button"
                                                className="btn btn-ghost btn-sm"
                                                onClick={() => setForm((f) => ({ ...f, codeMap: f.codeMap.filter((_, j) => j !== i) }))}
                                                aria-label={t('interfaces.removeCode', { code: row.code || '—' })}
                                            >
                                                {t('common.remove')}
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                    <div>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm((f) => ({ ...f, codeMap: [...f.codeMap, { code: '', panel: '' }] }))}>
                            {t('interfaces.addCode')}
                        </button>
                    </div>
                </section>

                <label className="check-line">
                    <input type="checkbox" checked={form.active} onChange={set('active')} />
                    <span>
                        <strong>{t('interfaces.active')}</strong>
                    </span>
                </label>
            </form>
        </Drawer>
    );
}
