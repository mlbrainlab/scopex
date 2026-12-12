import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { authClient, roleLabel } from '../lib/auth';
import { initials } from '../lib/format';
import { fetchUnmatchedCount } from '../lib/api';
import { t } from '../i18n';

// Closes a popup menu on Escape or a click outside it.
function useDismiss(open, setOpen, ref) {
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
    }, [open, setOpen, ref]);
}

export default function Layout() {
    const { data: session } = authClient.useSession();
    const isAdmin = session?.user.role === 'admin';
    const canVerify = isAdmin || session?.user.role === 'verifier';
    const location = useLocation();
    const waiting = useUnmatchedCount(location.pathname);
    const undelivered = waiting.undelivered ?? 0;
    const waitingTotal = waiting.open + waiting.emrOrders + undelivered;
    const waitingText = [
        waiting.open > 0 && t('nav.unmatchedCount', { count: waiting.open }),
        waiting.emrOrders > 0 && t('nav.emrOrdersCount', { count: waiting.emrOrders }),
        undelivered > 0 && t('nav.undeliveredCount', { count: undelivered }),
    ]
        .filter(Boolean)
        .join('; ');

    return (
        <div className="shell">
            <header className="topbar">
                <div className="topbar-inner">
                    <NavLink to="/" className="brand" aria-label={t('nav.home')}>
                        <img src="/logo-mark.svg" alt="" width="32" height="32" />
                        <span className="brand-name">Scopex</span>
                        <span className="brand-sub">{t('nav.brandSub')}</span>
                    </NavLink>
                    <nav className="nav" aria-label={t('nav.main')}>
                        <NavLink to="/" end className={({ isActive }) => (isActive || /^\/orders\//.test(location.pathname) ? 'nav-link active' : 'nav-link')}>
                            {t('nav.worklist')}
                        </NavLink>
                        <NavLink to="/receive" className="nav-link">
                            {t('nav.receive')}
                        </NavLink>
                        {canVerify && (
                            <NavLink to="/review" className="nav-link">
                                {t('nav.review')}
                            </NavLink>
                        )}
                        <NavLink to="/patients" className="nav-link">
                            {t('nav.patients')}
                        </NavLink>
                        <NavLink to="/imports" className="nav-link">
                            {t('nav.imports')}
                        </NavLink>
                        <NavLink to="/dashboard" className="nav-link">
                            {t('nav.dashboard')}
                        </NavLink>
                        <NavLink to="/instruments" className={({ isActive }) => (isActive || /^\/(messages|unmatched|interfaces)/.test(location.pathname) ? 'nav-link active' : 'nav-link')}>
                            {t('nav.instruments')}
                            {waitingTotal > 0 && (
                                <span className="nav-count" title={waitingText}>
                                    {waitingTotal}
                                    <span className="visually-hidden"> {waitingText}</span>
                                </span>
                            )}
                        </NavLink>
                        {isAdmin && <AdminMenu active={location.pathname.startsWith('/admin/')} />}
                    </nav>
                    {session && <UserMenu user={session.user} />}
                </div>
            </header>
            <main className="page">
                <Outlet />
            </main>
            <footer className="site-footer">
                {t('nav.footer')}{' '}
                <a href="https://github.com/mlbrainlab/scopex" target="_blank" rel="noreferrer">
                    {t('nav.source')}
                </a>
            </footer>
        </div>
    );
}

const ADMIN_LINKS = [
    ['/admin/users', 'nav.users'],
    ['/admin/catalogue', 'nav.catalogue'],
    ['/admin/settings', 'nav.settings'],
    ['/admin/audit', 'nav.audit'],
    ['/admin/bridges', 'nav.bridges'],
    ['/admin/printers', 'nav.printers'],
    ['/admin/fhir', 'nav.fhir'],
    ['/admin/retention', 'nav.retention'],
];

// How many analyzer results wait to be matched, and EMR orders that couldn't
// be placed, checked on each page change and when a page changes them.
function useUnmatchedCount(pathname) {
    const [count, setCount] = useState({ open: 0, emrOrders: 0, undelivered: 0 });
    useEffect(() => {
        let live = true;
        const load = () => fetchUnmatchedCount().then((n) => live && setCount(n), () => {});
        load();
        window.addEventListener('scopex:unmatched', load);
        return () => {
            live = false;
            window.removeEventListener('scopex:unmatched', load);
        };
    }, [pathname]);
    return count;
}

function AdminMenu({ active }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    useDismiss(open, setOpen, ref);
    return (
        <div className="nav-menu hide-md" ref={ref}>
            <button type="button" className={active ? 'nav-link active' : 'nav-link'} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
                {t('nav.admin')}
                <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
                </svg>
            </button>
            {open && (
                <div className="menu menu-left" role="menu">
                    {ADMIN_LINKS.map(([to, key]) => (
                        <NavLink key={to} to={to} role="menuitem" className="menu-item" onClick={() => setOpen(false)}>
                            {t(key)}
                        </NavLink>
                    ))}
                </div>
            )}
        </div>
    );
}

function UserMenu({ user }) {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    const navigate = useNavigate();
    useDismiss(open, setOpen, ref);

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
                    {user.role === 'admin' && (
                        <div className="show-md">
                            <div className="menu-section">{t('nav.admin')}</div>
                            {ADMIN_LINKS.map(([to, key]) => (
                                <NavLink key={to} to={to} role="menuitem" className="menu-item" onClick={() => setOpen(false)}>
                                    {t(key)}
                                </NavLink>
                            ))}
                        </div>
                    )}
                    <button type="button" role="menuitem" className="menu-item" onClick={signOut}>
                        {t('nav.signOut')}
                    </button>
                </div>
            )}
        </div>
    );
}
