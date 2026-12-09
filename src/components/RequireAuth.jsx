import { useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import { authClient, TWO_FACTOR_ROLES } from '../lib/auth';
import { fetchMe } from '../lib/api';
import TwoFactorSetup from './TwoFactorSetup';
import { t } from '../i18n';

// Whether this verifier or admin still has to set up two-factor sign-in.
// Only asked when the session says it's off; the server decides (demo
// accounts are exempt in demo mode) and enforces it either way.
function useTwoFactorGate(session) {
    const user = session?.user;
    const check = Boolean(user && TWO_FACTOR_ROLES.includes(user.role) && !user.twoFactorEnabled);
    const [state, setState] = useState({ for: null, required: false });
    useEffect(() => {
        if (!check) return undefined;
        let live = true;
        fetchMe()
            .then((me) => live && setState({ for: user.id, required: me.twoFactorRequired }))
            .catch(() => live && setState({ for: user.id, required: false }));
        return () => {
            live = false;
        };
    }, [check, user?.id]);
    if (!check) return { pending: false, required: false, done: () => {} };
    return {
        pending: state.for !== user.id,
        required: state.for === user.id && state.required,
        done: () => setState({ for: user.id, required: false }),
    };
}

export default function RequireAuth({ roles }) {
    const { data: session, isPending } = authClient.useSession();
    const location = useLocation();
    // Only the outermost guard (no roles) checks two-factor setup.
    const gate = useTwoFactorGate(roles ? null : session);

    if (isPending || gate.pending) {
        return (
            <div className="splash" role="status">
                {t('common.loading')}
            </div>
        );
    }
    if (!session) {
        return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
    }
    if (gate.required) return <TwoFactorSetup user={session.user} onDone={gate.done} />;
    if (roles && !roles.includes(session.user.role)) {
        return (
            <div className="page-header">
                <div>
                    <h1>{t('auth.notAvailable')}</h1>
                    <p className="page-lede">{t('auth.notAvailableLede')}</p>
                </div>
            </div>
        );
    }
    return <Outlet />;
}
