import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, vi } from 'vitest';
import App from './App';
import { normalizeSubmission } from './lib/api';

// The auth client is replaced with a controllable fake; all data is synthetic.
const auth = vi.hoisted(() => ({
    session: null,
    signIn: vi.fn(),
    signOut: vi.fn(),
    verifyTotp: vi.fn(),
    verifyBackupCode: vi.fn(),
    enable: vi.fn(),
    listUsers: vi.fn(),
}));

vi.mock('./lib/auth', async (importOriginal) => {
    const real = await importOriginal();
    return {
        ...real,
        authClient: {
            useSession: () => ({ data: auth.session, isPending: false }),
            signIn: { email: (...args) => auth.signIn(...args) },
            signOut: (...args) => auth.signOut(...args),
            admin: { listUsers: (...args) => auth.listUsers(...args) },
            twoFactor: {
                verifyTotp: (...args) => auth.verifyTotp(...args),
                verifyBackupCode: (...args) => auth.verifyBackupCode(...args),
                enable: (...args) => auth.enable(...args),
            },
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
        saveSettings: vi.fn(),
        receiveByBarcode: vi.fn(),
        markLabelsPrinted: vi.fn(),
        fetchPrinters: vi.fn(),
        fetchMe: vi.fn(),
        resetTwoFactor: vi.fn(),
        verifyAuditLog: vi.fn(),
    });
    return { ...real, ...api };
});

// Verifiers and admins have two-factor sign-in on, as they must.
const user = (role, extra = {}) => ({ user: { id: `u-${role}`, name: `Test ${role}`, email: `${role}@lab.test`, role, twoFactorEnabled: role !== 'technician', ...extra } });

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
    api.fetchPrinters.mockResolvedValue([]);
    api.fetchMe.mockResolvedValue({ twoFactorEnabled: false, twoFactorRequired: false });
    api.resetTwoFactor.mockResolvedValue(undefined);
    auth.session = null;
    for (const fn of [auth.verifyTotp, auth.verifyBackupCode, auth.enable]) fn.mockReset();
    auth.listUsers.mockReset().mockResolvedValue({ data: { users: [] } });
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

test('in demo mode, the top bar switches to another test account', async () => {
    const accounts = [
        { email: 'admin@demo.test', name: 'Demo Admin', role: 'admin', password: 'demo-pass-1234' },
        { email: 'technician@lab.test', name: 'Demo Technician', role: 'technician', password: 'demo-pass-1234' },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ accounts }) })));
    try {
        auth.session = user('technician');
        auth.signIn.mockImplementation(async ({ email }) => {
            auth.session = user('admin', { email });
            return { error: null };
        });
        renderAt('/patients');
        fireEvent.click(await screen.findByRole('button', { name: /demo mode/i }));
        const menu = screen.getByRole('menu', { name: 'Switch test account' });
        // The account signed in now is marked and can't be picked again.
        const current = within(menu).getByRole('menuitemradio', { name: /Demo Technician/ });
        expect(current).toHaveAttribute('aria-checked', 'true');
        expect(current).toBeDisabled();
        fireEvent.click(within(menu).getByRole('menuitemradio', { name: /Demo Admin/ }));
        await waitFor(() => expect(auth.signIn).toHaveBeenCalledWith({ email: 'admin@demo.test', password: 'demo-pass-1234' }));
        await waitFor(() => expect(window.location.pathname).toBe('/'));
    } finally {
        vi.unstubAllGlobals();
    }
});

test('without demo mode there is no account switcher', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    try {
        auth.session = user('technician');
        renderAt('/patients');
        await act(async () => {});
        expect(screen.queryByRole('button', { name: /demo mode/i })).not.toBeInTheDocument();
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

// ---------- Two-factor sign-in and the audit log (Phase 2c) ----------

const typeInto = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

test('after the password, people with two-factor sign-in enter a code', async () => {
    auth.signIn.mockResolvedValue({ data: { twoFactorRedirect: true, twoFactorMethods: ['totp'] }, error: null });
    auth.verifyTotp.mockResolvedValueOnce({ error: { status: 401, code: 'INVALID_CODE' } }).mockImplementationOnce(async () => {
        auth.session = user('verifier');
        return { data: {}, error: null };
    });
    renderAt('/login?next=%2Freview');
    typeInto(/email/i, 'verifier@lab.test');
    typeInto(/password/i, 'a-password-123');
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    const code = await screen.findByLabelText('Code');
    fireEvent.change(code, { target: { value: '12345' } });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled(); // six digits needed
    fireEvent.change(code, { target: { value: '123 456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/didn’t work/);
    expect(auth.verifyTotp).toHaveBeenCalledWith({ code: '123456' });

    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '654321' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(window.location.pathname).toBe('/review'));
});

test('a backup code can be used instead, and an expired step starts over', async () => {
    auth.signIn.mockResolvedValue({ data: { twoFactorRedirect: true }, error: null });
    auth.verifyBackupCode.mockResolvedValue({ error: { status: 401, code: 'INVALID_TWO_FACTOR_COOKIE' } });
    renderAt('/login');
    typeInto(/email/i, 'admin@lab.test');
    typeInto(/password/i, 'a-password-123');
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    fireEvent.click(await screen.findByRole('button', { name: /backup code instead/i }));
    fireEvent.change(screen.getByLabelText('Backup code'), { target: { value: 'abcde-fghij' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/took too long/);
    expect(auth.verifyBackupCode).toHaveBeenCalledWith({ code: 'abcde-fghij' });
    expect(screen.getByLabelText(/password/i)).toHaveValue('');
});

test('a verifier without two-factor sign-in sets it up before anything else', async () => {
    auth.session = user('verifier', { twoFactorEnabled: false });
    api.fetchMe.mockResolvedValue({ twoFactorEnabled: false, twoFactorRequired: true });
    auth.enable.mockResolvedValue({
        data: { totpURI: 'otpauth://totp/Scopex:verifier%40lab.test?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Scopex', backupCodes: ['aaaaa-11111', 'bbbbb-22222'] },
        error: null,
    });
    auth.verifyTotp.mockResolvedValue({ data: {}, error: null });
    renderAt('/');

    expect(await screen.findByRole('heading', { name: 'Scopex' })).toBeInTheDocument();
    expect(screen.getByText('Set up two-factor sign-in')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /worklist/i })).not.toBeInTheDocument();
    typeInto('Your password', 'a-password-123');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    expect(await screen.findByRole('img', { name: /QR code/ })).toBeInTheDocument();
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    expect(screen.getByText('aaaaa-11111')).toBeInTheDocument();
    const finish = screen.getByRole('button', { name: 'Turn on two-factor sign-in' });
    typeInto(/enter the code/i, '123456');
    expect(finish).toBeDisabled(); // backup codes not confirmed yet
    fireEvent.click(screen.getByLabelText('I’ve saved my backup codes'));
    fireEvent.click(finish);
    await waitFor(() => expect(auth.verifyTotp).toHaveBeenCalledWith({ code: '123456' }));
    expect(await screen.findByRole('heading', { level: 1, name: /worklist/i })).toBeInTheDocument();
    expect(auth.enable).toHaveBeenCalledWith({ password: 'a-password-123' });
});

test('demo accounts the server exempts go straight in', async () => {
    auth.session = user('admin', { twoFactorEnabled: false });
    api.fetchMe.mockResolvedValue({ twoFactorEnabled: false, twoFactorRequired: false });
    renderAt('/');
    expect(await screen.findByRole('heading', { level: 1, name: /worklist/i })).toBeInTheDocument();
});

test('admins see who has two-factor sign-in and can reset it for others', async () => {
    auth.session = user('admin');
    auth.listUsers.mockResolvedValue({
        data: {
            users: [
                { id: 'u-admin', name: 'Test admin', email: 'admin@lab.test', role: 'admin', twoFactorEnabled: true, createdAt: '2026-12-01' },
                { id: 'u-v', name: 'Vera Verifier', email: 'v@lab.test', role: 'verifier', twoFactorEnabled: true, createdAt: '2026-12-01' },
                { id: 'u-n', name: 'New Verifier', email: 'n@lab.test', role: 'verifier', twoFactorEnabled: false, createdAt: '2026-12-01' },
                { id: 'u-t', name: 'Tess Tech', email: 't@lab.test', role: 'technician', createdAt: '2026-12-01' },
            ],
        },
    });
    renderAt('/admin/users');
    const row = (name) => within(screen.getByRole('table')).getByText(name).closest('tr');
    await screen.findByText('Vera Verifier');
    expect(within(row('Vera Verifier')).getByText('On')).toBeInTheDocument();
    expect(within(row('New Verifier')).getByText('Not set up')).toBeInTheDocument();
    expect(within(row('Tess Tech')).getByText('Off')).toBeInTheDocument();

    fireEvent.click(row('Test admin'));
    expect(await screen.findByText(/Two-factor sign-in/, { selector: 'h3' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset two-factor sign-in' })).not.toBeInTheDocument(); // not for yourself
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(row('Vera Verifier'));
    fireEvent.click(await screen.findByRole('button', { name: 'Reset two-factor sign-in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, reset it' }));
    await waitFor(() => expect(api.resetTwoFactor).toHaveBeenCalledWith('u-v'));
});

test('the audit log check shows the result and the latest record', async () => {
    auth.session = user('admin');
    api.verifyAuditLog.mockResolvedValueOnce({
        ok: true, rows: 42, latest: { seq: 42, hash: 'a'.repeat(64), at: '2026-12-09T10:00:00Z' }, earlier: { rows: 3 }, unchained: 0, problemCount: 0, problems: [],
    }).mockResolvedValueOnce({
        ok: false, rows: 41, latest: { seq: 42, hash: 'b'.repeat(64), at: '2026-12-09T10:00:00Z' }, earlier: { rows: 0 }, unchained: 0, problemCount: 2,
        problems: [{ kind: 'edited', seq: 7 }, { kind: 'missing', seq: 9, upTo: 9 }],
    });
    renderAt('/admin/audit');
    fireEvent.click(await screen.findByRole('button', { name: 'Check integrity' }));
    expect(await screen.findByText('No changes found.')).toBeInTheDocument();
    expect(screen.getByText(/42 records checked/)).toBeInTheDocument();
    expect(screen.getByText('a'.repeat(64))).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Check integrity' }));
    expect(await screen.findByText('2 problems found.')).toBeInTheDocument();
    expect(screen.getByText('Record 7 was changed after it was written.')).toBeInTheDocument();
    expect(screen.getByText('Record numbers 9–9 are missing.')).toBeInTheDocument();
});

test('saving lab settings keeps the export switch as it was', async () => {
    auth.session = user('admin');
    api.fetchSettings.mockResolvedValue({ ...settings, exportHistorical: true });
    api.saveSettings.mockImplementation(async (body) => ({ ...settings, ...body }));
    renderAt('/admin/settings');
    expect(await screen.findByRole('checkbox', { name: /send imported records to other systems/i })).toBeChecked();
    fireEvent.change(screen.getByLabelText(/lab name/i), { target: { value: 'Renamed Lab' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith(expect.objectContaining({ labName: 'Renamed Lab', exportHistorical: true })));
});

test('worklist rows from an earlier system are marked, and shown only when asked for', async () => {
    auth.session = user('technician');
    api.fetchOrders.mockImplementation(async (params) =>
        params.historical === '1' ? [{ ...detail.order, accession: '190305-0001', source: 'historical', status: 'completed', patient, specimens: { total: 1, received: 1, rejected: 0 } }] : [],
    );
    renderAt('/');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Show imported' }));
    expect(await screen.findByText('190305-0001')).toBeInTheDocument();
    expect(screen.getByText('Imported')).toBeInTheDocument();
    expect(api.fetchOrders).toHaveBeenLastCalledWith(expect.objectContaining({ historical: '1' }));
});
