import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';

// Label printers: the admin page and printing labels through the lab bridge.
// All data is synthetic.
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
        fetchBridges: vi.fn(),
        fetchPrinters: vi.fn(),
        createPrinter: vi.fn(),
        updatePrinter: vi.fn(),
        fetchPrintJobs: vi.fn(),
        fetchPrintJob: vi.fn(),
        retryPrintJob: vi.fn(),
        cancelPrintJob: vi.fn(),
        printOnPrinter: vi.fn(),
        fetchOrder: vi.fn(),
        fetchSettings: vi.fn(),
        markLabelsPrinted: vi.fn(),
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

const bridge = { _id: 'b1', name: 'Bench PC', paired: true, lastSeenAt: new Date().toISOString(), status: { pending: 0 }, instruments: 0 };
const zebra = { _id: 'pr1', name: 'Reception Zebra', bridge: 'b1', bridgeName: 'Bench PC', host: '10.0.0.50', port: 9100, dpi: 203, isDefault: true, active: true, bridgeSeen: true, bridgeCanPrint: true };
const failedJob = { _id: 'j9', status: 'failed', labels: 3, printed: 0, attempts: 5, lastError: 'ECONNREFUSED', queuedAt: '2026-12-11T08:00:00Z', printerName: 'Reception Zebra', createdBy: { name: 'Test technician' } };
const detail = {
    order: { _id: 'o1', accession: '261211-0001', status: 'ordered', priority: 'routine', panels: [] },
    patient: { _id: 'p1', mrn: 'T-1', familyName: 'Testperson', givenName: 'Alex', dob: '1980-04-02', sex: 'F' },
    specimens: [{ _id: 's1', barcode: '261211000101', index: 1, containerType: 'EDTA tube (lavender)', panelCodes: ['CBC'], status: 'collected', labelsPrinted: 0 }],
};
const settings = { label: { widthMm: 50, heightMm: 25, showDob: true, showPanels: true, showCollected: true } };

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.fetchUnmatchedCount.mockResolvedValue({ open: 0, emrOrders: 0 });
    api.fetchBridges.mockResolvedValue([bridge]);
    api.fetchPrinters.mockResolvedValue([zebra]);
    api.fetchPrintJobs.mockResolvedValue([]);
    api.fetchOrder.mockResolvedValue(detail);
    api.fetchSettings.mockResolvedValue(settings);
});

describe('label printers page', () => {
    test('shows printers, and which bridges need updating', async () => {
        as('admin');
        api.fetchPrinters.mockResolvedValue([zebra, { ...zebra, _id: 'pr2', name: 'Old Zebra', isDefault: false, bridgeCanPrint: false }]);
        renderAt('/admin/printers');
        const row = (await screen.findByText('Old Zebra')).closest('tr');
        expect(within(row).getByText(/needs updating/i)).toBeInTheDocument();
        expect(within(screen.getByText('Reception Zebra').closest('tr')).getByText('Ready')).toBeInTheDocument();
        expect(within(row).getByText('10.0.0.50:9100')).toBeInTheDocument();
    });

    test('adds a printer', async () => {
        as('admin');
        api.fetchPrinters.mockResolvedValue([]);
        api.createPrinter.mockResolvedValue(zebra);
        renderAt('/admin/printers');
        fireEvent.click(await screen.findByRole('button', { name: 'Add printer' }));
        await screen.findByRole('option', { name: 'Bench PC' });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Lab Zebra' } });
        fireEvent.change(screen.getByLabelText('Lab bridge'), { target: { value: 'b1' } });
        fireEvent.change(screen.getByLabelText('Address'), { target: { value: ' 192.168.1.60 ' } });
        fireEvent.change(screen.getByLabelText('Resolution'), { target: { value: '300' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(api.createPrinter).toHaveBeenCalledWith({ name: 'Lab Zebra', bridge: 'b1', host: '192.168.1.60', port: 9100, dpi: 300, isDefault: false, active: true }),
        );
    });

    test('failed jobs can be tried again', async () => {
        as('admin');
        api.fetchPrintJobs.mockResolvedValue([failedJob]);
        api.retryPrintJob.mockResolvedValue({ ...failedJob, status: 'pending' });
        renderAt('/admin/printers');
        const row = (await screen.findByText('ECONNREFUSED')).closest('tr');
        fireEvent.click(within(row).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(api.retryPrintJob).toHaveBeenCalledWith('j9'));
        expect(api.fetchPrintJobs).toHaveBeenCalledWith('failed');
    });

    test('is for admins only', async () => {
        as('technician');
        renderAt('/admin/printers');
        expect(await screen.findByRole('heading', { name: /not available/i })).toBeInTheDocument();
        expect(api.fetchPrintJobs).not.toHaveBeenCalled();
    });
});

describe('printing labels on a label printer', () => {
    test('sends the labels to the default printer and shows when they printed', async () => {
        as('technician');
        api.printOnPrinter.mockResolvedValue({ _id: 'j1', status: 'pending', labels: 1, printed: 0, printerName: 'Reception Zebra' });
        api.fetchPrintJob.mockResolvedValue({ _id: 'j1', status: 'done', labels: 1, printed: 1, printerName: 'Reception Zebra' });
        renderAt('/print/labels/261211-0001');
        fireEvent.click(await screen.findByRole('button', { name: 'Print on Reception Zebra' }));
        await waitFor(() => expect(api.printOnPrinter).toHaveBeenCalledWith('pr1', ['s1']));
        expect(await screen.findByText(/waiting for the lab bridge/)).toBeInTheDocument();
        expect(await screen.findByText('1 label printed on Reception Zebra', {}, { timeout: 5000 })).toBeInTheDocument();
        // Counted by Scopex when the bridge answers, not here.
        expect(api.markLabelsPrinted).not.toHaveBeenCalled();
    });

    test('a failed job says why and can be tried again', async () => {
        as('technician');
        api.printOnPrinter.mockResolvedValue({ ...failedJob, _id: 'j1', labels: 1 });
        api.retryPrintJob.mockResolvedValue({ _id: 'j1', status: 'pending', labels: 1, printerName: 'Reception Zebra' });
        api.fetchPrintJob.mockResolvedValue({ _id: 'j1', status: 'pending', labels: 1, printerName: 'Reception Zebra' });
        renderAt('/print/labels/261211-0001');
        fireEvent.click(await screen.findByRole('button', { name: 'Print on Reception Zebra' }));
        expect(await screen.findByText('Not printed on Reception Zebra: ECONNREFUSED')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(api.retryPrintJob).toHaveBeenCalledWith('j1'));
    });

    test('without printers, only browser printing', async () => {
        as('technician');
        api.fetchPrinters.mockResolvedValue([]);
        renderAt('/print/labels/261211-0001');
        expect(await screen.findByRole('button', { name: 'Print' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /print on/i })).toBeNull();
    });
});
