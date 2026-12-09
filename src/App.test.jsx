import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, vi } from 'vitest';
import App from './App';
import { normalizeSubmission } from './lib/api';

// The auth client is replaced with a controllable fake; all data is synthetic.
const auth = vi.hoisted(() => ({
    session: null,
    signIn: vi.fn(),
    signOut: vi.fn(),
}));

vi.mock('./lib/auth', async (importOriginal) => {
    const real = await importOriginal();
    return {
        ...real,
        authClient: {
            useSession: () => ({ data: auth.session, isPending: false }),
            signIn: { email: (...args) => auth.signIn(...args) },
            signOut: (...args) => auth.signOut(...args),
            admin: { listUsers: vi.fn(async () => ({ data: { users: [] } })) },
        },
    };
});

// Synthetic API responses for the LIS screens.
const patient = { _id: 'p1', mrn: 'T-1', familyName: 'Testperson', givenName: 'Alex', dob: '1980-04-02', sex: 'F' };
const panels = [
    { code: 'CBC', name: 'Blood Test', color: 2, containerType: 'EDTA tube (lavender)', active: true, analytes: [] },
    { code: 'STOOL', name: 'Stool Examination', color: 6, containerType: 'Stool container', active: true, analytes: [] },
];
const detail = {
    order: { _id: 'o1', accession: '261208-0001', status: 'ordered', priority: 'urgent', panels: [panels[0]], createdBy: { name: 'Test technician' }, createdAt: '2026-12-08T09:00:00Z' },
    patient,
    specimens: [
        { _id: 's1', barcode: '261208000101', index: 1, containerType: 'EDTA tube (lavender)', panelCodes: ['CBC'], status: 'awaiting_collection', labelsPrinted: 0 },
        { _id: 's2', barcode: '261208000102', index: 2, containerType: 'Stool container', panelCodes: ['STOOL'], status: 'rejected', labelsPrinted: 0 },
    ],
};
const settings = { labName: 'Test Lab', timezone: 'UTC', twoPersonVerification: true, containerTypes: ['EDTA tube (lavender)'], label: { widthMm: 50, heightMm: 25, showDob: true, showPanels: true, showCollected: true } };

const api = vi.hoisted(() => ({}));
vi.mock('./lib/api', async (importOriginal) => {
    const real = await importOriginal();
    Object.assign(api, {
        fetchOrders: vi.fn(),
        fetchOrder: vi.fn(),
        createOrder: vi.fn(),
        fetchPanels: vi.fn(),
        fetchPatients: vi.fn(),
        fetchPatient: vi.fn(),
        fetchSettings: vi.fn(),
        receiveByBarcode: vi.fn(),
        markLabelsPrinted: vi.fn(),
    });
    return { ...real, ...api };
});

const user = (role) => ({ user: { id: `u-${role}`, name: `Test ${role}`, email: `${role}@lab.test`, role } });

function renderAt(path) {
    window.history.pushState({}, '', path);
    return render(<App />);
}

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.fetchOrders.mockResolvedValue([{ ...detail.order, patient, specimens: { total: 2, received: 0, rejected: 1 } }]);
    api.fetchOrder.mockResolvedValue(detail);
    api.createOrder.mockResolvedValue(detail);
    api.fetchPanels.mockResolvedValue(panels);
    api.fetchPatients.mockResolvedValue([patient]);
    api.fetchPatient.mockResolvedValue({ patient, orders: [] });
    api.fetchSettings.mockResolvedValue(settings);
    api.receiveByBarcode.mockResolvedValue({ specimen: { ...detail.specimens[0], status: 'received' }, order: { accession: '261208-0001', priority: 'routine' }, patient });
    api.markLabelsPrinted.mockResolvedValue({ updated: 1 });
    auth.session = null;
    auth.signIn.mockReset();
    auth.signOut.mockReset().mockImplementation(async () => {
        auth.session = null;
        return {};
    });
});

test('signed-out visitors are sent to the login page', () => {
    renderAt('/admin');
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
    expect(window.location.search).toBe('?next=%2Fadmin');
});

test('a wrong password shows an error and stays on the login page', async () => {
    auth.signIn.mockResolvedValue({ error: { status: 401, message: 'Invalid email or password' } });
    renderAt('/login');
    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'tech@lab.test' } });
    fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'wrong-password' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/incorrect/i);
    expect(auth.signIn).toHaveBeenCalledWith({ email: 'tech@lab.test', password: 'wrong-password' });
});

test('test accounts on the login page sign in with one click', async () => {
    const accounts = [
        { email: 'admin@demo.test', name: 'Demo Admin', role: 'admin', password: 'demo-pass-1234' },
        { email: 'tech@demo.test', name: 'Demo Technician', role: 'technician', password: 'demo-pass-1234' },
    ];
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ accounts }) }));
    vi.stubGlobal('fetch', fetchMock);
    try {
        auth.signIn.mockResolvedValue({ error: null });
        renderAt('/login');
        const button = await screen.findByRole('button', { name: 'Sign in as Demo Technician' });
        // Checked before signing in: afterwards the page navigates away.
        expect(screen.getByText('Admin')).toBeInTheDocument();
        expect(fetchMock).toHaveBeenCalledWith('/api/v1/demo/accounts', expect.anything());
        fireEvent.click(button);
        await waitFor(() => expect(auth.signIn).toHaveBeenCalledWith({ email: 'tech@demo.test', password: 'demo-pass-1234' }));
    } finally {
        vi.unstubAllGlobals();
    }
});

test('no test accounts are shown when demo mode is off', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    try {
        renderAt('/login');
        await act(async () => {});
        expect(screen.queryByText('Test accounts')).not.toBeInTheDocument();
    } finally {
        vi.unstubAllGlobals();
    }
});

test('technicians see the worklist but not the admin menu', async () => {
    auth.session = user('technician');
    renderAt('/');
    expect(screen.getByRole('heading', { level: 1, name: /worklist/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^admin/i })).not.toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'TESTPERSON, Alex' })).toBeInTheDocument();
});

test('technicians cannot open admin pages directly', () => {
    auth.session = user('technician');
    renderAt('/admin/catalogue');
    expect(screen.getByRole('heading', { name: /not available/i })).toBeInTheDocument();
});

test('admins reach the users page, also from its old address', async () => {
    auth.session = user('admin');
    renderAt('/users');
    expect(await screen.findByRole('heading', { level: 1, name: /^users$/i })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/admin/users');
    fireEvent.click(screen.getAllByRole('button', { name: /^admin/i })[0]);
    expect(screen.getAllByRole('menuitem', { name: /test catalogue/i }).length).toBeGreaterThan(0);
});

test('signing out returns to the login page', async () => {
    auth.session = user('verifier');
    renderAt('/');
    fireEvent.click(screen.getByRole('button', { name: /test verifier/i }));
    await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: /sign out/i }));
    });
    expect(auth.signOut).toHaveBeenCalled();
    await waitFor(() => expect(window.location.pathname).toBe('/login'));
});

test('a new order needs a patient and a test', async () => {
    auth.session = user('technician');
    renderAt('/orders/new');
    fireEvent.click(await screen.findByRole('button', { name: /place order/i }));
    expect(screen.getByText(/choose a patient/i)).toBeInTheDocument();
    expect(screen.getByText(/choose at least one test/i)).toBeInTheDocument();
    expect(api.createOrder).not.toHaveBeenCalled();
});

test('placing an order for an existing patient', async () => {
    auth.session = user('technician');
    renderAt('/orders/new');
    fireEvent.change(await screen.findByRole('searchbox', { name: /search patients/i }), { target: { value: 'test' } });
    fireEvent.click(await screen.findByRole('button', { name: /testperson/i }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /blood test/i }));
    fireEvent.click(screen.getByRole('radio', { name: /urgent/i }));
    fireEvent.click(screen.getByRole('button', { name: /place order/i }));

    await waitFor(() =>
        expect(api.createOrder).toHaveBeenCalledWith({ patientId: 'p1', panels: ['CBC'], clinician: '', priority: 'urgent', notes: '' }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: /order 261208-0001/i })).toBeInTheDocument();
    expect(window.location.search).toBe('?created=1');
    expect(screen.getAllByRole('link', { name: /print labels/i }).length).toBeGreaterThan(0);
});

test('scanning a specimen receives it and reports problems', async () => {
    auth.session = user('technician');
    renderAt('/receive');
    const input = await screen.findByLabelText(/specimen barcode/i);
    fireEvent.change(input, { target: { value: '261208000101' } });
    fireEvent.submit(input.closest('form'));
    expect(await screen.findByRole('link', { name: /testperson/i })).toBeInTheDocument();
    expect(api.receiveByBarcode).toHaveBeenCalledWith('261208000101');

    api.receiveByBarcode.mockRejectedValueOnce({ response: { status: 409, data: { code: 'already_received' } } });
    fireEvent.change(input, { target: { value: '261208000101' } });
    fireEvent.submit(input.closest('form'));
    expect(await screen.findByText('Already received', { selector: '.status' })).toBeInTheDocument();
    expect(document.activeElement).toBe(input);
});

test('the label sheet has one barcode per usable specimen and counts the print', async () => {
    auth.session = user('technician');
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderAt('/print/labels/261208-0001');
    const barcodes = await screen.findAllByRole('img', { name: /^barcode/i });
    expect(barcodes.map((b) => b.getAttribute('aria-label'))).toEqual(['Barcode 261208000101']);
    fireEvent.click(screen.getByRole('button', { name: /^print$/i }));
    expect(print).toHaveBeenCalled();
    expect(api.markLabelsPrinted).toHaveBeenCalledWith(['s1']);
    print.mockRestore();
});

test('normalizeSubmission reads both stored record shapes', () => {
    const older = normalizeSubmission({ templateName: 'Blood Test', formData: { Name: 'A', 'Lab ID': '1', Date: '2024-08-10', Hemoglobin: '13', filePath: '/tmp/x' } }, 0);
    expect(older).toMatchObject({ patientName: 'A', labID: '1', results: [['Hemoglobin', '13']], legacyFile: true, attachmentId: null });
    expect(older.date.getDate()).toBe(10);

    const newer = normalizeSubmission({ templateName: 'Blood Test', date: '2024-09-01T10:00:00Z', formData: { patientName: 'B', labID: '2', caseID: '3', attachmentId: 'abc' } }, 1);
    expect(newer).toMatchObject({ patientName: 'B', labID: '2', caseID: '3', results: [], attachmentId: 'abc', legacyFile: false });
});
