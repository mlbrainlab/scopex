import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';

// Admin → FHIR clients. All data is synthetic.
const auth = vi.hoisted(() => ({ session: null }));
vi.mock('./lib/auth', async (importOriginal) => {
    const real = await importOriginal();
    return {
        ...real,
        authClient: {
            useSession: () => ({ data: auth.session, isPending: false }),
            signIn: { email: vi.fn() },
            signOut: vi.fn(),
        },
    };
});

const api = vi.hoisted(() => ({}));
vi.mock('./lib/api', async (importOriginal) => {
    const real = await importOriginal();
    Object.assign(api, {
        fetchUnmatchedCount: vi.fn(),
        fetchFhirClients: vi.fn(),
        createFhirClient: vi.fn(),
        updateFhirClient: vi.fn(),
    });
    return { ...real, ...api };
});

const as = (role) => {
    auth.session = { user: { id: `u-${role}`, name: `Test ${role}`, email: `${role}@lab.test`, role, twoFactorEnabled: true } };
};
const renderAt = (path) => {
    window.history.pushState({}, '', path);
    return render(<App />);
};

const jwks = '{"keys":[{"kty":"EC","crv":"P-384","x":"x","y":"y"}]}';
const client = { _id: 'c1', name: 'Ward EMR', clientId: 'scopex-0123456789abcdef01234567', jwks, resources: ['Patient'], active: true, lastTokenAt: null };

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.fetchUnmatchedCount.mockResolvedValue({ open: 0, emrOrders: 0, undelivered: 0 });
    api.fetchFhirClients.mockResolvedValue({ fhirBase: 'https://lab.example.org/fhir/r4', tokenUrl: 'https://lab.example.org/fhir/r4/auth/token', resources: ['Patient'], clients: [client] });
});

describe('FHIR clients', () => {
    test('shows the addresses and each client’s ID', async () => {
        as('admin');
        renderAt('/admin/fhir');
        expect(await screen.findByText('https://lab.example.org/fhir/r4/auth/token')).toBeInTheDocument();
        const row = screen.getByText('Ward EMR', { selector: 'strong' }).closest('tr');
        expect(within(row).getByText(client.clientId)).toBeInTheDocument();
        expect(within(row).getByText('Never')).toBeInTheDocument();
    });

    test('admins add one with its public keys and what it may read', async () => {
        as('admin');
        api.createFhirClient.mockResolvedValue({ ...client, _id: 'c2' });
        renderAt('/admin/fhir');
        fireEvent.click(await screen.findByRole('button', { name: 'Add FHIR client' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Warehouse' } });
        fireEvent.change(within(dialog).getByLabelText('Public keys (JWK set)'), { target: { value: jwks } });
        expect(within(dialog).getByLabelText('Patient')).toBeChecked();
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(api.createFhirClient).toHaveBeenCalledWith({ name: 'Warehouse', jwks, resources: ['Patient'], active: true }));
    });

    test('admins turn one off', async () => {
        as('admin');
        api.updateFhirClient.mockResolvedValue({ ...client, active: false });
        renderAt('/admin/fhir');
        fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByLabelText(/Active/));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(api.updateFhirClient).toHaveBeenCalledWith('c1', { name: 'Ward EMR', jwks, resources: ['Patient'], active: false }));
    });

    test('not for other roles', async () => {
        as('technician');
        renderAt('/admin/fhir');
        await waitFor(() => expect(screen.queryByText('FHIR clients', { selector: 'h1' })).not.toBeInTheDocument());
        expect(api.fetchFhirClients).not.toHaveBeenCalled();
    });
});
