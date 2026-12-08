import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import Layout from './components/Layout';
import RequireAuth from './components/RequireAuth';
import { ToastProvider } from './components/Toast';
import OrdersPage from './pages/OrdersPage';
import LoginPage from './pages/LoginPage';

// Chart.js only loads when someone opens the dashboard.
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));

const loading = <p className="muted">Loading…</p>;

export default function App() {
    return (
        <ToastProvider>
            <BrowserRouter>
                <Routes>
                    <Route path="login" element={<LoginPage />} />
                    <Route element={<RequireAuth />}>
                        <Route element={<Layout />}>
                            <Route index element={<OrdersPage />} />
                            <Route
                                path="admin"
                                element={
                                    <Suspense fallback={loading}>
                                        <DashboardPage />
                                    </Suspense>
                                }
                            />
                            <Route element={<RequireAuth roles={['admin']} />}>
                                <Route
                                    path="users"
                                    element={
                                        <Suspense fallback={loading}>
                                            <UsersPage />
                                        </Suspense>
                                    }
                                />
                            </Route>
                            <Route path="*" element={<NotFound />} />
                        </Route>
                    </Route>
                </Routes>
            </BrowserRouter>
        </ToastProvider>
    );
}

function NotFound() {
    return (
        <div className="page-header">
            <div>
                <h1>Page not found</h1>
                <p className="page-lede">Use the navigation above to get back to lab orders.</p>
            </div>
        </div>
    );
}
