import { lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import Layout from './components/Layout';
import { ToastProvider } from './components/Toast';
import OrdersPage from './pages/OrdersPage';

// Chart.js only loads when someone opens the dashboard.
const DashboardPage = lazy(() => import('./pages/DashboardPage'));

export default function App() {
    return (
        <ToastProvider>
            <BrowserRouter>
                <Routes>
                    <Route element={<Layout />}>
                        <Route index element={<OrdersPage />} />
                        <Route
                            path="admin"
                            element={
                                <Suspense fallback={<p className="muted">Loading dashboard…</p>}>
                                    <DashboardPage />
                                </Suspense>
                            }
                        />
                        <Route path="*" element={<NotFound />} />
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
