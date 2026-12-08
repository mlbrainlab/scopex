import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

const user = (role) => ({ user: { id: `u-${role}`, name: `Test ${role}`, email: `${role}@lab.test`, role } });

function renderAt(path) {
    window.history.pushState({}, '', path);
    return render(<App />);
}

beforeEach(() => {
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
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in as Demo Technician' }));
        await waitFor(() => expect(auth.signIn).toHaveBeenCalledWith({ email: 'tech@demo.test', password: 'demo-pass-1234' }));
        expect(fetchMock).toHaveBeenCalledWith('/api/v1/demo/accounts', expect.anything());
        expect(screen.getByText('Admin')).toBeInTheDocument();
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

test('technicians see the worklist but not user management', () => {
    auth.session = user('technician');
    renderAt('/');
    expect(screen.getByRole('heading', { level: 1, name: /lab orders/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /users/i })).not.toBeInTheDocument();
});

test('technicians cannot open the users page directly', () => {
    auth.session = user('technician');
    renderAt('/users');
    expect(screen.getByRole('heading', { name: /not available/i })).toBeInTheDocument();
});

test('admins get the users page', async () => {
    auth.session = user('admin');
    renderAt('/users');
    expect(await screen.findByRole('heading', { level: 1, name: /^users$/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /users/i })).toBeInTheDocument();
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

test('report form flags missing required fields instead of submitting', () => {
    auth.session = user('technician');
    renderAt('/');
    const row = screen.getByText('Jane Smith').closest('tr');
    fireEvent.click(within(row).getByRole('button', { name: /enter results/i }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Semen Examination')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /save report/i }));

    expect(within(dialog).getAllByText('Required')).toHaveLength(6);
    expect(within(dialog).getByLabelText(/abstinence/i)).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByLabelText(/report date/i)).not.toHaveAttribute('aria-invalid');
});

test('normalizeSubmission reads both stored record shapes', () => {
    const older = normalizeSubmission({ templateName: 'Blood Test', formData: { Name: 'A', 'Lab ID': '1', Date: '2024-08-10', Hemoglobin: '13', filePath: '/tmp/x' } }, 0);
    expect(older).toMatchObject({ patientName: 'A', labID: '1', results: [['Hemoglobin', '13']], legacyFile: true, attachmentId: null });
    expect(older.date.getDate()).toBe(10);

    const newer = normalizeSubmission({ templateName: 'Blood Test', date: '2024-09-01T10:00:00Z', formData: { patientName: 'B', labID: '2', caseID: '3', attachmentId: 'abc' } }, 1);
    expect(newer).toMatchObject({ patientName: 'B', labID: '2', caseID: '3', results: [], attachmentId: 'abc', legacyFile: false });
});
