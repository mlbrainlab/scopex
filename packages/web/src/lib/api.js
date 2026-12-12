import axios from 'axios';

// Same-origin calls with the session cookie: the API is served beside the
// app (Docker, Vercel), and the Vite dev server proxies /api to it.
const http = axios.create({ baseURL: '/api/v1', withCredentials: true });

// A 401 means the session ended: send the user back to the login page.
http.interceptors.response.use(undefined, (err) => {
    if (err.response?.status === 401 && !window.location.pathname.startsWith('/login')) {
        window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    }
    return Promise.reject(err);
});

// Reports from before Phase 2 (read-only).
export async function fetchSubmissions() {
    const { data } = await http.get('/submissions');
    return Array.isArray(data) ? data : [];
}

// ---------- Lab settings, catalogue, patients, orders, specimens ----------

export const fetchSettings = () => http.get('/settings').then((r) => r.data);
export const saveSettings = (changes) => http.put('/settings', changes).then((r) => r.data);

export const fetchPanels = () => http.get('/panels').then((r) => r.data);
export const createPanel = (panel) => http.post('/panels', panel).then((r) => r.data);
export const updatePanel = (code, panel) => http.patch(`/panels/${encodeURIComponent(code)}`, panel).then((r) => r.data);
export const loadExamplePanels = () => http.post('/panels/examples').then((r) => r.data);

export const fetchPatients = (q) => http.get('/patients', { params: q ? { q } : {} }).then((r) => r.data);
export const fetchPatient = (id) => http.get(`/patients/${encodeURIComponent(id)}`).then((r) => r.data);
export const createPatient = (patient) => http.post('/patients', patient).then((r) => r.data);
export const updatePatient = (id, changes) => http.patch(`/patients/${encodeURIComponent(id)}`, changes).then((r) => r.data);

export const fetchOrders = (params) => http.get('/orders', { params }).then((r) => r.data);
export const fetchOrder = (accession) => http.get(`/orders/${encodeURIComponent(accession)}`).then((r) => r.data);
export const createOrder = (order) => http.post('/orders', order).then((r) => r.data);
export const cancelOrder = (accession, reason) => http.post(`/orders/${encodeURIComponent(accession)}/cancel`, { reason }).then((r) => r.data);

const specimenAction = (id, action, body = {}) => http.post(`/specimens/${encodeURIComponent(id)}/${action}`, body).then((r) => r.data);
export const collectSpecimen = (id) => specimenAction(id, 'collect');
export const receiveSpecimen = (id) => specimenAction(id, 'receive');
export const rejectSpecimen = (id, reason) => specimenAction(id, 'reject', { reason });
export const receiveByBarcode = (barcode) => http.post('/specimens/receive', { barcode }).then((r) => r.data);
export const markLabelsPrinted = (ids) => http.post('/specimens/labels-printed', { ids }).then((r) => r.data);

// ---------- Results ----------

const reportPath = (accession, code, action = '') =>
    `/reports/${encodeURIComponent(accession)}/${encodeURIComponent(code)}${action ? `/${action}` : ''}`;
export const fetchReport = (accession, code) => http.get(reportPath(accession, code)).then((r) => r.data);
export const saveReport = (accession, code, body) => http.put(reportPath(accession, code), body).then((r) => r.data);
export const submitReport = (accession, code, body) => http.post(reportPath(accession, code, 'submit'), body).then((r) => r.data);
// password: the verifier's electronic signature, when the lab asks for one.
export const verifyReport = (accession, code, rev, password) =>
    http.post(reportPath(accession, code, 'verify'), password === undefined ? { rev } : { rev, password }).then((r) => r.data);
export const sendBackReport = (accession, code, comment, rev) => http.post(reportPath(accession, code, 'send-back'), { comment, rev }).then((r) => r.data);
export const correctReport = (accession, code, reason, rev) => http.post(reportPath(accession, code, 'correct'), { reason, rev }).then((r) => r.data);
export const fetchReviewQueue = () => http.get('/reports', { params: { status: 'awaiting_review' } }).then((r) => r.data);
export const fetchPatientReport = (accession) => http.get(`/orders/${encodeURIComponent(accession)}/report`).then((r) => r.data);
export const markReportPrinted = (accession) => http.post(`/orders/${encodeURIComponent(accession)}/report/printed`);
export const fetchStats = (params) => http.get('/stats', { params }).then((r) => r.data);

// ---------- Imports and order documents ----------

export const startImport = (body) => http.post('/imports', body).then((r) => r.data);
export const previewImport = (id, items) => http.post(`/imports/${encodeURIComponent(id)}/preview`, { items }).then((r) => r.data);
export const commitImport = (id, items) => http.post(`/imports/${encodeURIComponent(id)}/commit`, { items }).then((r) => r.data);
// Historical records: the file goes up with its mapping; the server reads
// it and the preview and import then name ranges of its items.
export function uploadHistorical(file, meta) {
    const form = new FormData();
    form.append('meta', JSON.stringify(meta));
    form.append('file', file);
    return http.post('/imports/historical', form).then((r) => r.data);
}
export const previewImportRange = (id, range) => http.post(`/imports/${encodeURIComponent(id)}/preview`, range).then((r) => r.data);
export const commitImportRange = (id, range) => http.post(`/imports/${encodeURIComponent(id)}/commit`, range).then((r) => r.data);
export const finishImport = (id) => http.post(`/imports/${encodeURIComponent(id)}/finish`).then((r) => r.data);
export const fetchImports = () => http.get('/imports').then((r) => r.data);
export const fetchImport = (id) => http.get(`/imports/${encodeURIComponent(id)}`).then((r) => r.data);
export const fetchImportMappings = (kind) => http.get('/imports/mappings', { params: { kind } }).then((r) => r.data);
export const saveImportMapping = (mapping) => http.post('/imports/mappings', mapping).then((r) => r.data);
export const deleteImportMapping = (id) => http.delete(`/imports/mappings/${encodeURIComponent(id)}`);

const docsPath = (accession) => `/orders/${encodeURIComponent(accession)}/attachments`;
export const fetchOrderDocuments = (accession) => http.get(docsPath(accession)).then((r) => r.data);
export function uploadOrderDocument(accession, file, panelCode) {
    const form = new FormData();
    if (panelCode) form.append('panelCode', panelCode);
    form.append('file', file);
    return http.post(docsPath(accession), form).then((r) => r.data);
}
export const removeOrderDocument = (accession, id, reason) => http.post(`${docsPath(accession)}/${encodeURIComponent(id)}/remove`, { reason }).then((r) => r.data);

// The server's message for a failed request, or a fallback.
export function errorMessage(err, fallback) {
    return err?.response?.data?.error ?? fallback;
}

// Test accounts listed on the sign-in screen. The API only offers them when
// DEMO_MODE is on; otherwise this returns an empty list.
export async function fetchDemoAccounts() {
    try {
        const res = await fetch('/api/v1/demo/accounts', { credentials: 'same-origin' });
        if (!res.ok) return [];
        const data = await res.json();
        return Array.isArray(data.accounts) ? data.accounts : [];
    } catch {
        return [];
    }
}

// Downloads go through the API, which checks the session and audits them.
export function attachmentUrl(id) {
    return `/api/v1/attachments/${encodeURIComponent(id)}`;
}

// Records were written in two shapes over time: older ones used the form
// labels ('Name', 'Lab ID'), newer ones the order fields (patientName, labID).
// Read both, and fall back to the server timestamp when no report date was set.
const META_KEYS = new Set(['patientName', 'Name', 'labID', 'Lab ID', 'caseID', 'Case ID', 'Date', 'Age', 'filePath', 'attachmentId']);

// A bare yyyy-mm-dd is a calendar day: read it in local time, not UTC midnight,
// so it doesn't display as the day before west of Greenwich.
function parseDate(raw) {
    if (!raw) return null;
    const m = typeof raw === 'string' && raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
}

export function normalizeSubmission(s, index) {
    const f = s.formData ?? {};
    const date = parseDate(f.Date || s.date || null);
    return {
        id: s._id ?? `row-${index}`,
        templateName: s.templateName ?? 'Unknown',
        patientName: f.patientName || f.Name || null,
        labID: f.labID || f['Lab ID'] || null,
        caseID: f.caseID || f['Case ID'] || null,
        age: f.Age || null,
        attachmentId: f.attachmentId || null,
        // Older records point at storage that no longer exists.
        legacyFile: !f.attachmentId && Boolean(f.filePath),
        date,
        results: Object.entries(f).filter(([k, v]) => !META_KEYS.has(k) && v !== '' && v != null),
    };
}

// ---------- Account security and the audit log ----------

// { twoFactorEnabled, twoFactorRequired } for the signed-in user.
export const fetchMe = () => http.get('/me').then((r) => r.data);
export const resetTwoFactor = (userId) => http.post(`/users/${encodeURIComponent(userId)}/reset-2fa`).then(() => undefined);
export const verifyAuditLog = () => http.post('/audit/verify').then((r) => r.data);

// ---------- Lab bridge, instruments, messages ----------

export const fetchBridges = () => http.get('/bridges').then((r) => r.data);
export const fetchFhirClients = () => http.get('/fhir-clients').then((r) => r.data);
export const fetchRetention = () => http.get('/retention').then((r) => r.data);
export const previewRetention = (cursor) => http.post('/retention/preview', cursor ? { cursor } : {}).then((r) => r.data);
export const startPurge = (password) => http.post('/retention/runs', { password }).then((r) => r.data);
export const stepPurge = (run) => http.post(`/retention/runs/${encodeURIComponent(run)}/step`).then((r) => r.data);
export const createFhirClient = (body) => http.post('/fhir-clients', body).then((r) => r.data);
export const updateFhirClient = (id, body) => http.put(`/fhir-clients/${id}`, body).then((r) => r.data);
export const createBridge = (name) => http.post('/bridges', { name }).then((r) => r.data);
export const newPairingCode = (id) => http.post(`/bridges/${encodeURIComponent(id)}/pairing`).then((r) => r.data);
export const revokeBridge = (id) => http.post(`/bridges/${encodeURIComponent(id)}/revoke`).then((r) => r.data);

export const fetchPrinters = () => http.get('/printers').then((r) => r.data);
export const createPrinter = (body) => http.post('/printers', body).then((r) => r.data);
export const updatePrinter = (id, body) => http.put(`/printers/${encodeURIComponent(id)}`, body).then((r) => r.data);
export const printOnPrinter = (id, specimens) => http.post(`/printers/${encodeURIComponent(id)}/print`, { specimens }).then((r) => r.data);
export const fetchPrintJobs = (status) => http.get('/print-jobs', { params: status ? { status } : {} }).then((r) => r.data);
export const fetchPrintJob = (id) => http.get(`/print-jobs/${encodeURIComponent(id)}`).then((r) => r.data);
export const retryPrintJob = (id) => http.post(`/print-jobs/${encodeURIComponent(id)}/retry`).then((r) => r.data);
export const cancelPrintJob = (id) => http.post(`/print-jobs/${encodeURIComponent(id)}/cancel`).then((r) => r.data);

export const fetchInstruments = () => http.get('/instruments').then((r) => r.data);
export const createInstrument = (body) => http.post('/instruments', body).then((r) => r.data);
export const updateInstrument = (id, body) => http.put(`/instruments/${encodeURIComponent(id)}`, body).then((r) => r.data);

export const fetchMessages = (params) => http.get('/messages', { params }).then((r) => r.data);
export const fetchMessage = (id) => http.get(`/messages/${encodeURIComponent(id)}`).then((r) => r.data);
export const reprocessMessage = (id) => http.post(`/messages/${encodeURIComponent(id)}/reprocess`).then((r) => r.data);
export const setAsideMessage = (id, note) => http.post(`/messages/${encodeURIComponent(id)}/resolve`, { note }).then((r) => r.data);
export const fetchEndpoints = () => http.get('/endpoints').then((r) => r.data);
export const createEndpoint = (body) => http.post('/endpoints', body).then((r) => r.data);
export const updateEndpoint = (id, body) => http.put(`/endpoints/${encodeURIComponent(id)}`, body).then((r) => r.data);
export const resendEndpoint = (id) => http.post(`/endpoints/${encodeURIComponent(id)}/resend`).then((r) => r.data);
export const fetchDeliveries = (params = {}) => http.get('/deliveries', { params }).then((r) => r.data);
export const resendDelivery = (id) => http.post(`/deliveries/${encodeURIComponent(id)}/resend`).then((r) => r.data);
export const stopDelivery = (id) => http.post(`/deliveries/${encodeURIComponent(id)}/cancel`).then((r) => r.data);
export const sendOrderResults = (accession) => http.post(`/orders/${encodeURIComponent(accession)}/send-results`).then((r) => r.data);
export const fetchMessageRaw = (id) => http.get(`/messages/${encodeURIComponent(id)}/raw`).then((r) => r.data.raw);

export const fetchUnmatched = (status = 'open') => http.get('/unmatched', { params: { status } }).then((r) => r.data);
// Results waiting to be matched, and EMR orders that couldn't be placed.
export const fetchUnmatchedCount = () => http.get('/unmatched/count').then((r) => ({ open: r.data.open ?? 0, emrOrders: r.data.emrOrders ?? 0, undelivered: r.data.undelivered ?? 0 }));
const unmatchedAction = (id, action, body = {}) => http.post(`/unmatched/${encodeURIComponent(id)}/${action}`, body).then((r) => r.data);
export const reprocessUnmatched = (id) => unmatchedAction(id, 'reprocess');
export const assignUnmatched = (id, accession) => unmatchedAction(id, 'assign', { accession });
export const discardUnmatched = (id, reason) => unmatchedAction(id, 'discard', { reason });
