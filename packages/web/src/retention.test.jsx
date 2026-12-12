import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';

// Admin → Records retention. All data is synthetic.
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
        fetchRetention: vi.fn(),
        previewRetention: vi.fn(),
        startPurge: vi.fn(),
        stepPurge: vi.fn(),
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
const zero = { orders: 0, reports: 0, specimens: 0, attachments: 0, deliveries: 0, messages: 0, unmatched: 0, importRows: 0, importBatches: 0, printJobs: 0, legacyReports: 0, patients: 0 };
const kept = { openOrders: 1, unfinishedResults: 0, sending: 0 };

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.fetchUnmatchedCount.mockResolvedValue({ open: 0, emrOrders: 0, undelivered: 0 });
    api.fetchRetention.mockResolvedValue({ years: 3, cutoff: '2023-12-12T00:00:00.000Z', runs: [] });
});

describe('records retention', () => {
    test('without a period nothing can be deleted', async () => {
        as('admin');
        api.fetchRetention.mockResolvedValue({ years: null, cutoff: null, runs: [] });
        renderAt('/admin/retention');
        expect(await screen.findByText(/No retention period is set/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Delete records' })).not.toBeInTheDocument();
    });

    test('counts first, then deletes after the admin’s password, step by step', async () => {
        as('admin');
        // Two counting steps, added up.
        api.previewRetention.mockResolvedValueOnce({ counts: { ...zero, orders: 2, patients: 1 }, kept, next: { phase: 'patients' } });
        api.previewRetention.mockResolvedValueOnce({ counts: { ...zero, patients: 1 }, kept: { openOrders: 0, unfinishedResults: 0, sending: 0 }, next: null });
        renderAt('/admin/retention');
        expect(await screen.findByText('Kept for 3 years')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Delete records' })).toBeDisabled();
        fireEvent.click(screen.getByRole('button', { name: 'Count records' }));
        expect(await screen.findByText('Would delete')).toBeInTheDocument();
        expect(api.previewRetention).toHaveBeenNthCalledWith(2, { phase: 'patients' });
        expect(screen.getByText('Patients', { selector: 'dt' }).nextSibling).toHaveTextContent('2');
        expect(screen.getByText('Orders still in progress', { selector: 'dt' }).nextSibling).toHaveTextContent('1');

        api.startPurge.mockRejectedValueOnce({ response: { status: 403, data: { code: 'wrong_password', attemptsLeft: 4 } } });
        fireEvent.click(screen.getByRole('button', { name: 'Delete records' }));
        expect(await screen.findByText(/a backup was taken/)).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText(/Your password/), { target: { value: 'wrong-one' } });
        fireEvent.click(screen.getAllByRole('button', { name: 'Delete records' }).at(-1));
        expect(await screen.findByText(/4 tries left/)).toBeInTheDocument();
        expect(api.stepPurge).not.toHaveBeenCalled();

        api.startPurge.mockResolvedValueOnce({ run: 'run1' });
        api.stepPurge.mockResolvedValueOnce({ run: 'run1', done: false, phase: 'messages', counts: { ...zero, orders: 2 }, kept });
        api.stepPurge.mockResolvedValueOnce({ run: 'run1', done: true, phase: null, counts: { ...zero, orders: 2, patients: 2 }, kept });
        fireEvent.change(screen.getByLabelText(/Your password/), { target: { value: 'right-one' } });
        fireEvent.click(screen.getAllByRole('button', { name: 'Delete records' }).at(-1));
        expect(await screen.findByText('Deleted')).toBeInTheDocument();
        expect(api.startPurge).toHaveBeenLastCalledWith('right-one');
        expect(api.stepPurge).toHaveBeenCalledTimes(2);
        expect(api.stepPurge).toHaveBeenCalledWith('run1');
        await waitFor(() => expect(api.fetchRetention).toHaveBeenCalledTimes(2));
    });

    test('is in the admin menu only', async () => {
        as('verifier');
        renderAt('/');
        await screen.findByRole('navigation');
        expect(screen.queryByRole('link', { name: 'Records retention' })).not.toBeInTheDocument();
    });
});
