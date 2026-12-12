import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import Layout from './components/Layout';
import RequireAuth from './components/RequireAuth';
import { ToastProvider } from './components/Toast';
import LoginPage from './pages/LoginPage';
import WorklistPage from './pages/WorklistPage';
import { t } from './i18n';

// Less-used screens load on demand (Chart.js only with the dashboard).
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const UsersPage = lazy(() => import('./pages/UsersPage'));
const NewOrderPage = lazy(() => import('./pages/NewOrderPage'));
const OrderPage = lazy(() => import('./pages/OrderPage'));
const ReceivePage = lazy(() => import('./pages/ReceivePage'));
const PatientsPage = lazy(() => import('./pages/PatientsPage'));
const PatientPage = lazy(() => import('./pages/PatientPage'));
const CataloguePage = lazy(() => import('./pages/CataloguePage'));
const LabSettingsPage = lazy(() => import('./pages/LabSettingsPage'));
const RetentionPage = lazy(() => import('./pages/RetentionPage'));
const LabelsPage = lazy(() => import('./pages/LabelsPage'));
const PatientReportPage = lazy(() => import('./pages/PatientReportPage'));
const ReviewQueuePage = lazy(() => import('./pages/ReviewQueuePage'));
const ReviewPage = lazy(() => import('./pages/ReviewPage'));
const AuditPage = lazy(() => import('./pages/AuditPage'));
const ImportPage = lazy(() => import('./pages/ImportPage'));
const ImportHistoryPage = lazy(() => import('./pages/ImportHistoryPage'));
const InstrumentsPage = lazy(() => import('./pages/InstrumentsPage'));
const MessagesPage = lazy(() => import('./pages/MessagesPage'));
const UnmatchedPage = lazy(() => import('./pages/UnmatchedPage'));
const BridgesPage = lazy(() => import('./pages/BridgesPage'));
const FhirClientsPage = lazy(() => import('./pages/FhirClientsPage'));
const PrintersPage = lazy(() => import('./pages/PrintersPage'));
const InterfacesPage = lazy(() => import('./pages/InterfacesPage'));

const lazyPage = (Page) => (
    <Suspense fallback={<p className="muted">{t('common.loading')}</p>}>
        <Page />
    </Suspense>
);

export default function App() {
    return (
        <ToastProvider>
            <BrowserRouter>
                <Routes>
                    <Route path="login" element={<LoginPage />} />
                    <Route element={<RequireAuth />}>
                        <Route path="print/labels/:accession" element={lazyPage(LabelsPage)} />
                        <Route path="print/labels" element={lazyPage(LabelsPage)} />
                        <Route path="print/report/:accession" element={lazyPage(PatientReportPage)} />
                        <Route element={<Layout />}>
                            <Route index element={<WorklistPage />} />
                            <Route path="orders/new" element={lazyPage(NewOrderPage)} />
                            <Route path="orders/:accession" element={lazyPage(OrderPage)} />
                            <Route path="receive" element={lazyPage(ReceivePage)} />
                            <Route path="patients" element={lazyPage(PatientsPage)} />
                            <Route path="patients/:id" element={lazyPage(PatientPage)} />
                            <Route path="dashboard" element={lazyPage(DashboardPage)} />
                            <Route path="imports" element={lazyPage(ImportPage)} />
                            <Route path="imports/history" element={lazyPage(ImportHistoryPage)} />
                            <Route path="imports/history/:id" element={lazyPage(ImportHistoryPage)} />
                            <Route path="instruments" element={lazyPage(InstrumentsPage)} />
                            <Route path="interfaces" element={lazyPage(InterfacesPage)} />
                            <Route path="messages" element={lazyPage(MessagesPage)} />
                            <Route path="messages/:id" element={lazyPage(MessagesPage)} />
                            <Route path="unmatched" element={lazyPage(UnmatchedPage)} />
                            <Route element={<RequireAuth roles={['verifier', 'admin']} />}>
                                <Route path="review" element={lazyPage(ReviewQueuePage)} />
                                <Route path="review/:accession/:code" element={lazyPage(ReviewPage)} />
                            </Route>
                            <Route element={<RequireAuth roles={['admin']} />}>
                                <Route path="admin/users" element={lazyPage(UsersPage)} />
                                <Route path="admin/catalogue" element={lazyPage(CataloguePage)} />
                                <Route path="admin/settings" element={lazyPage(LabSettingsPage)} />
                                <Route path="admin/audit" element={lazyPage(AuditPage)} />
                                <Route path="admin/bridges" element={lazyPage(BridgesPage)} />
                                <Route path="admin/printers" element={lazyPage(PrintersPage)} />
                                <Route path="admin/fhir" element={lazyPage(FhirClientsPage)} />
                                <Route path="admin/retention" element={lazyPage(RetentionPage)} />
                            </Route>
                            {/* Addresses from before Phase 2. */}
                            <Route path="admin" element={<Navigate to="/dashboard" replace />} />
                            <Route path="users" element={<Navigate to="/admin/users" replace />} />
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
                <h1>{t('notFound.title')}</h1>
                <p className="page-lede">{t('notFound.lede')}</p>
            </div>
        </div>
    );
}
