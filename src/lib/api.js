import axios from 'axios';

// Same-origin calls: Vercel serves /api beside the app, and the Vite dev
// server proxies /api to the Express server (see vite.config.js).
const http = axios.create({ baseURL: '/api' });

export async function uploadFile(file) {
    const body = new FormData();
    body.append('file', file);
    const { data } = await http.post('/upload', body);
    return data.filePath;
}

export async function submitReport(templateName, formData) {
    await http.post('/form-submit', { templateName, formData });
}

export async function fetchSubmissions() {
    const { data } = await http.get('/form-submissions');
    return Array.isArray(data) ? data : [];
}

// Records were written in two shapes over time: older ones used the form
// labels ('Name', 'Lab ID'), newer ones the order fields (patientName, labID).
// Read both, and fall back to the server timestamp when no report date was set.
const META_KEYS = new Set(['patientName', 'Name', 'labID', 'Lab ID', 'caseID', 'Case ID', 'Date', 'Age', 'filePath']);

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
        filePath: f.filePath || null,
        date,
        results: Object.entries(f).filter(([k, v]) => !META_KEYS.has(k) && v !== '' && v != null),
    };
}
