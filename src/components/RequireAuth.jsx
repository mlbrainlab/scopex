import { Navigate, Outlet, useLocation } from 'react-router';
import { authClient } from '../lib/auth';

// Renders child routes only for a signed-in user (optionally with one of `roles`).
export default function RequireAuth({ roles }) {
    const { data: session, isPending } = authClient.useSession();
    const location = useLocation();

    if (isPending) {
        return (
            <div className="splash" role="status">
                Loading…
            </div>
        );
    }
    if (!session) {
        return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
    }
    if (roles && !roles.includes(session.user.role)) {
        return (
            <div className="page-header">
                <div>
                    <h1>Not available</h1>
                    <p className="page-lede">Your role doesn’t have access to this page.</p>
                </div>
            </div>
        );
    }
    return <Outlet />;
}
