import { useCallback, useEffect, useState } from 'react';
import Drawer from '../components/Drawer';
import { useToast } from '../components/Toast';
import { authClient, ROLES, roleLabel } from '../lib/auth';
import { formatDate, initials } from '../lib/format';

const MIN_PASSWORD = 10;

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
                    <h1>Users</h1>
                    <p className="page-lede">People who can sign in to Scopex, and what their role lets them do.</p>
                </div>
                <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
                    Add user
                </button>
            </div>

            {state.status === 'error' && (
                <div className="banner banner-error" role="alert">
                    <strong>Couldn’t load users.</strong>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={load}>
                        Try again
                    </button>
                </div>
            )}

            <div className="card table-card">
                <table className="table table-stack">
                    <thead>
                        <tr>
                            <th>Name</th>
                            <th>Role</th>
                            <th className="hide-sm">Added</th>
                            <th>Status</th>
                            <th aria-label="Actions" />
                        </tr>
                    </thead>
                    <tbody>
                        {state.status === 'loading' &&
                            Array.from({ length: 3 }, (_, i) => (
                                <tr key={i} className="skeleton-row">
                                    <td colSpan={5}>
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
                                                {u.name} {u.id === session?.user.id && <span className="muted">(you)</span>}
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
                                    {u.banned ? <span className="status status-pending">Deactivated</span> : <span className="status status-good">Active</span>}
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
                                        Edit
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

    const run = async (fn, message) => {
        setError('');
        setBusy(true);
        const { error: err } = await fn();
        setBusy(false);
        if (err) setError(err.message || 'That didn’t work. Try again.');
        else onSaved(message);
    };

    const save = (e) => {
        e.preventDefault();
        if (isNew) {
            if (!name.trim() || !email.trim()) return setError('Name and email are required.');
            if (password.length < MIN_PASSWORD) return setError(`The password needs at least ${MIN_PASSWORD} characters.`);
            return run(() => authClient.admin.createUser({ name: name.trim(), email: email.trim(), password, role }), `${name.trim()} can now sign in.`);
        }
        return run(async () => {
            if (role !== user.role) {
                const r = await authClient.admin.setRole({ userId: user.id, role });
                if (r.error) return r;
            }
            if (password) {
                if (password.length < MIN_PASSWORD) return { error: { message: `The new password needs at least ${MIN_PASSWORD} characters.` } };
                const r = await authClient.admin.setUserPassword({ userId: user.id, newPassword: password });
                if (r.error) return r;
            }
            return {};
        }, `Saved changes for ${user.name}.`);
    };

    const toggleActive = () =>
        run(
            () => (user.banned ? authClient.admin.unbanUser({ userId: user.id }) : authClient.admin.banUser({ userId: user.id, banReason: 'Deactivated by an admin' })),
            user.banned ? `${user.name} can sign in again.` : `${user.name} can no longer sign in.`,
        );

    return (
        <Drawer
            open
            onClose={onClose}
            title={isNew ? 'Add user' : user.name}
            subtitle={isNew ? 'They sign in with this email and password.' : user.email}
            width={460}
            footer={
                <>
                    {!isNew && !isSelf && (
                        <button type="button" className="btn btn-ghost footer-left" onClick={toggleActive} disabled={busy}>
                            {user.banned ? 'Reactivate' : 'Deactivate'}
                        </button>
                    )}
                    <button type="button" className="btn btn-ghost" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" form="user-form" className="btn btn-primary" disabled={busy}>
                        {busy ? 'Saving…' : isNew ? 'Add user' : 'Save changes'}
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
                            <label htmlFor="u-name">Full name</label>
                            <input id="u-name" className="input" value={name} onChange={(e) => setName(e.target.value)} data-autofocus autoComplete="off" />
                        </div>
                        <div className="field">
                            <label htmlFor="u-email">Email</label>
                            <input id="u-email" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
                        </div>
                    </>
                )}

                <fieldset className="field role-options" disabled={isSelf}>
                    <legend>Role</legend>
                    {ROLES.map((r) => (
                        <label key={r.value} className={`role-option ${role === r.value ? 'selected' : ''}`}>
                            <input type="radio" name="role" value={r.value} checked={role === r.value} onChange={() => setRole(r.value)} />
                            <span>
                                <strong>{r.label}</strong>
                                <span className="muted small">{r.description}</span>
                            </span>
                        </label>
                    ))}
                    {isSelf && <span className="muted small">You can’t change your own role.</span>}
                </fieldset>

                <div className="field">
                    <label htmlFor="u-password">{isNew ? 'Temporary password' : 'Set a new password'}</label>
                    <input
                        id="u-password"
                        className="input"
                        type="password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        autoComplete="new-password"
                        placeholder={isNew ? `At least ${MIN_PASSWORD} characters` : 'Leave empty to keep the current one'}
                    />
                </div>
            </form>
        </Drawer>
    );
}
