import { useCallback, useEffect, useState } from 'react';
import Drawer from '../components/Drawer';
import { useToast } from '../components/Toast';
import { authClient, ROLES, roleLabel, TWO_FACTOR_ROLES } from '../lib/auth';
import { resetTwoFactor } from '../lib/api';
import { formatDate, initials } from '../lib/format';
import { t } from '../i18n';

const MIN_PASSWORD = 10;

function TwoFactorStatus({ user }) {
    if (user.twoFactorEnabled) return <span className="status status-good">{t('users.twoFactorOn')}</span>;
    if (TWO_FACTOR_ROLES.includes(user.role)) return <span className="status status-pending">{t('users.twoFactorMissing')}</span>;
    return <span className="muted">{t('users.twoFactorOff')}</span>;
}

export default function UsersPage() {
    const { data: session } = authClient.useSession();
    const notify = useToast();
    const [state, setState] = useState({ status: 'loading', users: [] });
    const [editing, setEditing] = useState(null); // null | 'new' | user

    const load = useCallback(async () => {
        const { data, error } = await authClient.admin.listUsers({ query: { limit: 500, sortBy: 'name', sortDirection: 'asc' } });
        setState(error ? { status: 'error', users: [] } : { status: 'ready', users: data.users });
    }, []);

    useEffect(() => {
        load();
    }, [load]);

    return (
        <>
            <div className="page-header">
                <div>
                    <h1>{t('users.title')}</h1>
                    <p className="page-lede">{t('users.lede')}</p>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
                    {t('users.add')}
                </button>
            </div>

            {state.status === 'error' && (
                <div className="banner banner-error" role="alert">
                    <strong>{t('users.loadError')}</strong>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={load}>
                        {t('users.retry')}
                    </button>
                </div>
            )}

            <div className="card table-card">
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>{t('users.name')}</th>
                            <th>{t('users.role')}</th>
                            <th className="hide-sm">{t('users.added')}</th>
                            <th>{t('users.status')}</th>
                            <th className="hide-phone">{t('users.twoFactor')}</th>
                            <th aria-label={t('common.actions')} />
                        </tr>
                    </thead>
                    <tbody>
                        {state.status === 'loading' &&
                            Array.from({ length: 3 }, (_, i) => (
                                <tr key={i} className="skeleton-row">
                                    <td colSpan={6}>
                                        <span className="skeleton" />
                                    </td>
                                </tr>
                            ))}
                        {state.users.map((u) => (
                            <tr key={u.id} className="row-clickable" onClick={() => setEditing(u)}>
                                <td className="cell-primary">
                                    <div className="patient">
                                        <span className="avatar" aria-hidden="true">
                                            {initials(u.name || u.email)}
                                        </span>
                                        <div>
                                            <div className="patient-name">
                                                {u.name} {u.id === session?.user.id && <span className="muted">{t('users.you')}</span>}
                                            </div>
                                            <div className="muted small">{u.email}</div>
                                        </div>
                                    </div>
                                </td>
                                <td className="cell-secondary">
                                    <span className="role-badge">{roleLabel(u.role)}</span>
                                </td>
                                <td className="nowrap hide-sm cell-meta">{formatDate(u.createdAt)}</td>
                                <td className="cell-tertiary">
                                    {u.banned ? <span className="status status-pending">{t('users.deactivated')}</span> : <span className="status status-good">{t('users.active')}</span>}
                                </td>
                                <td className="hide-phone">
                                    <TwoFactorStatus user={u} />
                                </td>
                                <td className="cell-action">
                                    <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setEditing(u);
                                        }}
                                    >
                                        {t('users.edit')}
                                    </button>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {editing && (
                <UserDrawer
                    user={editing === 'new' ? null : editing}
                    isSelf={editing !== 'new' && editing.id === session?.user.id}
                    onClose={() => setEditing(null)}
                    onSaved={(message) => {
                        notify(message);
                        setEditing(null);
                        load();
                    }}
                />
            )}
        </>
    );
}

function UserDrawer({ user, isSelf, onClose, onSaved }) {
    const isNew = !user;
    const [name, setName] = useState(user?.name ?? '');
    const [email, setEmail] = useState(user?.email ?? '');
    const [role, setRole] = useState(user?.role ?? 'technician');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [confirmReset, setConfirmReset] = useState(false);

    const run = async (fn, message) => {
        setError('');
        setBusy(true);
        const { error: err } = await fn();
        setBusy(false);
        if (err) setError(err.message || t('users.failed'));
        else onSaved(message);
    };

    const save = (e) => {
        e.preventDefault();
        if (isNew) {
            if (!name.trim() || !email.trim()) return setError(t('users.needNameEmail'));
            if (password.length < MIN_PASSWORD) return setError(t('users.passwordShort', { min: MIN_PASSWORD }));
            return run(() => authClient.admin.createUser({ name: name.trim(), email: email.trim(), password, role }), t('users.created', { name: name.trim() }));
        }
        return run(async () => {
            if (role !== user.role) {
                const r = await authClient.admin.setRole({ userId: user.id, role });
                if (r.error) return r;
            }
            if (password) {
                if (password.length < MIN_PASSWORD) return { error: { message: t('users.passwordShort', { min: MIN_PASSWORD }) } };
                const r = await authClient.admin.setUserPassword({ userId: user.id, newPassword: password });
                if (r.error) return r;
            }
            return {};
        }, t('users.saved', { name: user.name }));
    };

    const toggleActive = () =>
        run(
            () => (user.banned ? authClient.admin.unbanUser({ userId: user.id }) : authClient.admin.banUser({ userId: user.id, banReason: t('users.deactivatedReason') })),
            user.banned ? t('users.reactivated', { name: user.name }) : t('users.deactivatedToast', { name: user.name }),
        );

    const reset = () =>
        run(async () => {
            try {
                await resetTwoFactor(user.id);
                return {};
            } catch (err) {
                return { error: { message: err.response?.data?.error } };
            }
        }, t('users.reset2faDone', { name: user.name }));

    return (
        <Drawer
            open
            onClose={onClose}
            title={isNew ? t('users.add') : user.name}
            subtitle={isNew ? t('users.newSubtitle') : user.email}
            width={460}
            footer={
                <>
                    {!isNew && !isSelf && (
                        <button type="button" className="btn btn-ghost footer-left" onClick={toggleActive} disabled={busy}>
                            {user.banned ? t('users.reactivate') : t('users.deactivate')}
                        </button>
                    )}
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        {t('common.cancel')}
                    </button>
                    <button type="submit" form="user-form" className="btn btn-primary" disabled={busy}>
                        {busy ? t('users.saving') : isNew ? t('users.add') : t('users.saveChanges')}
                    </button>
                </>
            }
        >
            <form id="user-form" onSubmit={save} noValidate className="stack">
                {error && (
                    <div className="banner banner-error" role="alert">
                        {error}
                    </div>
                )}
                {isNew && (
                    <>
                        <div className="field">
                            <label htmlFor="u-name">{t('users.fullName')}</label>
                            <input id="u-name" className="input" value={name} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
                        </div>
                        <div className="field">
                            <label htmlFor="u-email">{t('users.email')}</label>
                            <input id="u-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
                        </div>
                    </>
                )}

                <fieldset className="field role-options" disabled={isSelf}>
                    <legend>{t('users.roleLegend')}</legend>
                    {ROLES.map((r) => (
                        <label key={r.value} className={`role-option ${role === r.value ? 'selected' : ''}`}>
                            <input type="radio" name="role" value={r.value} checked={role === r.value} onChange={() => setRole(r.value)} />
                            <span>
                                <strong>{r.label}</strong>
                                <span className="muted small">{r.description}</span>
                            </span>
                        </label>
                    ))}
                    {isSelf && <span className="muted small">{t('users.ownRole')}</span>}
                </fieldset>

                <div className="field">
                    <label htmlFor="u-password">{isNew ? t('users.tempPassword') : t('users.newPassword')}</label>
                    <input
                        id="u-password"
                        className="input"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder={isNew ? t('users.passwordPlaceholderNew', { min: MIN_PASSWORD }) : t('users.passwordPlaceholderKeep')}
                    />
                </div>

                {!isNew && (
                    <section className="user-security">
                        <h3>{t('users.twoFactorSection')}</h3>
                        <p className="muted small">
                            {user.twoFactorEnabled ? t('users.twoFactorOnText') : TWO_FACTOR_ROLES.includes(user.role) ? t('users.twoFactorRequiredText') : t('users.twoFactorOptionalText')}
                        </p>
                        {user.twoFactorEnabled && !isSelf && (
                            <div>
                                {confirmReset ? (
                                    <button type="button" className="btn btn-danger btn-sm" onClick={reset} disabled={busy}>
                                        {t('users.reset2faConfirm')}
                                    </button>
                                ) : (
                                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmReset(true)}>
                                        {t('users.reset2fa')}
                                    </button>
                                )}
                            </div>
                        )}
                    </section>
                )}
            </form>
        </Drawer>
    );
}
