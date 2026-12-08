import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { authClient, roleLabel } from '../lib/auth';
import { initials } from '../lib/format';

export default function Layout() {
    const { data: session } = authClient.useSession();
    const isAdmin = session?.user.role === 'admin';

    return (
        <div className="shell">
            <header className="topbar">
                <div className="topbar-inner">
                    <NavLink to="/" className="brand" aria-label="Scopex home">
                        <img src="/logo-mark.png" alt="" width="32" height="32" />
                        <span className="brand-name">Scopex</span>
                        <span className="brand-sub">Lab reporting</span>
                    </NavLink>
                    <nav className="nav" aria-label="Main">
                        <NavLink to="/" end className="nav-link">
                            Lab orders
                        </NavLink>
                        <NavLink to="/admin" className="nav-link">
                            Dashboard
                        </NavLink>
                        {isAdmin && (
                            <NavLink to="/users" className="nav-link">
                                Users
                            </NavLink>
                        )}
                    </nav>
                    {session && <UserMenu user={session.user} />}
                </div>
            </header>
            <main className="page">
                <Outlet />
            </main>
            <footer className="site-footer">
                Scopex · open-source lab information system ·{' '}
                <a href="https://github.com/mlbrainlab/scopex" target="_blank" rel="noreferrer">
                    source
                </a>
            </footer>
        </div>
    );
}

function UserMenu({ user }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    const navigate = useNavigate();

    useEffect(() => {
        if (!open) return undefined;
        const close = (e) => {
            if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target)) setOpen(false);
        };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', close);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', close);
        };
    }, [open]);

    const signOut = async () => {
        await authClient.signOut();
        navigate('/login', { replace: true });
    };

    return (
        <div className="user-menu" ref={ref}>
            <button type="button" className="user-button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                <span className="avatar avatar-on-dark" aria-hidden="true">
                    {initials(user.name || user.email)}
                </span>
                <span className="user-button-name">{user.name || user.email}</span>
            </button>
            {open && (
                <div className="menu" role="menu">
                    <div className="menu-header">
                        <div className="menu-name">{user.name}</div>
                        <div className="muted">{user.email}</div>
                        <span className="role-badge">{roleLabel(user.role)}</span>
                    </div>
                    <button type="button" role="menuitem" className="menu-item" onClick={signOut}>
                        Sign out
                    </button>
                </div>
            )}
        </div>
    );
}
