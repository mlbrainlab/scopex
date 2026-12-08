import { NavLink, Outlet } from 'react-router';

export default function Layout() {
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
                    </nav>
                </div>
            </header>
            <main className="page">
                <Outlet />
            </main>
            <footer className="site-footer">© {new Date().getFullYear()} Scopex</footer>
        </div>
    );
}
