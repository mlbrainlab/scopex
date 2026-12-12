import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import App from './App';

// EMR interfaces: the page, orders that need attention, and EMR messages in
// the message log. All data is synthetic.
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
        fetchPanels: vi.fn(),
        fetchEndpoints: vi.fn(),
        createEndpoint: vi.fn(),
        updateEndpoint: vi.fn(),
        fetchMessages: vi.fn(),
        fetchMessage: vi.fn(),
        fetchInstruments: vi.fn(),
        reprocessMessage: vi.fn(),
        setAsideMessage: vi.fn(),
        fetchDeliveries: vi.fn(),
        resendDelivery: vi.fn(),
        stopDelivery: vi.fn(),
        resendEndpoint: vi.fn(),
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

const bridge = { _id: 'b1', name: 'Ward PC', paired: true, lastSeenAt: new Date().toISOString(), status: { pending: 0 }, instruments: 0 };
const emr = {
    _id: 'e1',
    name: 'General Hospital EMR',
    bridge: 'b1',
    bridgeName: 'Ward PC',
    active: true,
    senderApp: 'HIS',
    senderFacility: '',
    ordersIn: { enabled: true, host: '', port: 6661, allowFrom: ['10.1.2.3'] },
    codeMap: [{ code: 'FBC', panel: 'CBC' }],
    connection: { state: 'connected', detail: '' },
    problems: 1,
    resultsOut: { enabled: true, kind: 'mllp', host: '10.1.2.3', port: 6672, folder: '', scope: 'ordered' },
    undelivered: 1,
    waiting: 2,
    oldestWaitingAt: '2026-12-11T09:00:00Z',
};
const refused = {
    _id: 'd1',
    endpoint: 'e1',
    endpointName: 'General Hospital EMR',
    accession: '261211-0007',
    panel: 'CBC',
    version: 2,
    status: 'rejected',
    reason: 'refused',
    ackCode: 'AE',
    lastError: 'The EMR refused them',
    queuedAt: '2026-12-11T10:00:00Z',
    failedAt: '2026-12-11T10:01:00Z',
};
const waiting = {
    _id: 'm1',
    channel: 'mllp',
    endpoint: 'e1',
    endpointName: 'General Hospital EMR',
    status: 'partial',
    reason: 'The EMR’s test XYZ isn’t in the catalogue or this interface’s code map',
    specimenIds: ['PL-30', 'PL-31'],
    accessions: [],
    createdAt: '2026-12-11T10:15:00Z',
};

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.fetchUnmatchedCount.mockResolvedValue({ open: 0, emrOrders: 1 });
    api.fetchBridges.mockResolvedValue([bridge]);
    api.fetchPanels.mockResolvedValue([{ code: 'CBC', name: 'Blood count', analytes: [] }]);
    api.fetchEndpoints.mockResolvedValue([emr]);
    api.fetchMessages.mockResolvedValue({ messages: [waiting], more: false });
    api.fetchInstruments.mockResolvedValue([]);
    api.fetchDeliveries.mockResolvedValue([refused]);
});

describe('EMR interfaces page', () => {
    test('shows each interface, its connection, and orders that need attention', async () => {
        as('technician');
        renderAt('/interfaces');
        const row = (await screen.findByText('General Hospital EMR', { selector: 'strong' })).closest('tr');
        expect(within(row).getByText('Connected')).toBeInTheDocument();
        expect(within(row).getByText(':6661', { exact: false })).toBeInTheDocument();
        expect(within(row).getByText('10.1.2.3')).toBeInTheDocument();
        expect(within(row).getByRole('link', { name: '1 waiting' })).toHaveAttribute('href', '/messages?open=true&endpoint=e1');
        expect(await screen.findByText(/XYZ isn’t in the catalogue/)).toBeInTheDocument();
        expect(api.fetchMessages).toHaveBeenCalledWith({ open: 'true' });
        // Only admins change interfaces and process messages again.
        expect(screen.queryByRole('button', { name: 'Add EMR interface' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Process again' })).toBeNull();
        // The nav counts the waiting order.
        expect(screen.getByTitle('1 EMR order needs attention')).toBeInTheDocument();
    });

    test('admins add an interface with its addresses and codes', async () => {
        as('admin');
        api.fetchEndpoints.mockResolvedValue([]);
        api.createEndpoint.mockResolvedValue(emr);
        renderAt('/interfaces');
        fireEvent.click(await screen.findByRole('button', { name: 'Add EMR interface' }));
        await screen.findByRole('option', { name: 'Ward PC' });
        fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'City EMR' } });
        fireEvent.change(screen.getByLabelText('Lab bridge'), { target: { value: 'b1' } });
        fireEvent.change(screen.getByLabelText('Port'), { target: { value: '6662' } });
        fireEvent.change(screen.getByLabelText('EMR addresses'), { target: { value: '10.0.0.5, 10.0.0.6' } });
        fireEvent.change(screen.getByLabelText('EMR application (MSH-3)'), { target: { value: ' CITY ' } });
        fireEvent.click(screen.getByRole('button', { name: 'Add a code' }));
        await screen.findByRole('option', { name: 'CBC · Blood count' });
        fireEvent.change(screen.getByLabelText('EMR code'), { target: { value: 'HEM1' } });
        fireEvent.change(screen.getByLabelText('Test'), { target: { value: 'CBC' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(api.createEndpoint).toHaveBeenCalledWith({
                name: 'City EMR',
                bridge: 'b1',
                senderApp: 'CITY',
                senderFacility: '',
                ordersIn: { enabled: true, host: '', port: 6662, allowFrom: ['10.0.0.5', '10.0.0.6'] },
                resultsOut: { enabled: false, kind: 'mllp', host: '', folder: '', username: '', hostKey: '', scope: 'ordered' },
                codeMap: [{ code: 'HEM1', panel: 'CBC' }],
                active: true,
            }),
        );
    });

    test('results out: where they go, what waits, and what didn’t arrive', async () => {
        as('technician');
        renderAt('/interfaces');
        const row = (await screen.findByText('General Hospital EMR', { selector: 'strong' })).closest('tr');
        expect(within(row).getByText('10.1.2.3:6672')).toBeInTheDocument();
        expect(within(row).getByText(/^2 waiting since/)).toBeInTheDocument();
        expect(within(row).getByRole('link', { name: '1 didn’t arrive' })).toHaveAttribute('href', '#undelivered');
        const failed = (await screen.findByText('The EMR refused them')).closest('tr');
        expect(within(failed).getByText('Refused')).toBeInTheDocument();
        expect(within(failed).getByRole('link', { name: '261211-0007' })).toHaveAttribute('href', '/orders/261211-0007');
        expect(within(failed).queryByRole('button', { name: 'Send again' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Send all again' })).toBeNull();
    });

    test('admins send results again, one or all', async () => {
        as('admin');
        api.resendDelivery.mockResolvedValue({ ...refused, status: 'pending' });
        api.resendEndpoint.mockResolvedValue({ queued: 3 });
        renderAt('/interfaces');
        const failed = (await screen.findByText('The EMR refused them')).closest('tr');
        fireEvent.click(within(failed).getByRole('button', { name: 'Send again' }));
        await waitFor(() => expect(api.resendDelivery).toHaveBeenCalledWith('d1'));
        expect(await screen.findByText('Queued to send again.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Send all again' }));
        await waitFor(() => expect(api.resendEndpoint).toHaveBeenCalledWith('e1'));
        expect(await screen.findByText('3 queued to send again.')).toBeInTheDocument();
    });

    test('admins set an interface to write results to a folder', async () => {
        as('admin');
        api.updateEndpoint.mockResolvedValue(emr);
        renderAt('/interfaces');
        const row = (await screen.findByText('General Hospital EMR', { selector: 'strong' })).closest('tr');
        fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
        await screen.findByRole('option', { name: 'Ward PC' });
        fireEvent.change(screen.getByLabelText('Send by'), { target: { value: 'file' } });
        fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'his/results' } });
        fireEvent.change(screen.getByLabelText('Which results'), { target: { value: 'all' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(api.updateEndpoint).toHaveBeenCalledWith('e1', expect.objectContaining({ resultsOut: { enabled: true, kind: 'file', host: '10.1.2.3', port: 6672, folder: 'his/results', username: '', hostKey: '', scope: 'all' } })),
        );
    });

    test('admins send results to an SFTP server, with the bridge’s key to add there', async () => {
        as('admin');
        const key = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDcmgyPV4ppwudLqjfo+6fLO+RTva+Dwsx62NxgS9mPX scopex-bridge';
        api.fetchBridges.mockResolvedValue([{ ...bridge, sshKey: key }]);
        api.updateEndpoint.mockResolvedValue({});
        renderAt('/interfaces');
        const row = (await screen.findByText('General Hospital EMR', { selector: 'strong' })).closest('tr');
        fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
        await screen.findByRole('option', { name: 'Ward PC' });
        fireEvent.change(screen.getByLabelText('Send by'), { target: { value: 'sftp' } });
        expect(screen.getByText(key)).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText('SFTP server address'), { target: { value: 'files.example.org' } });
        fireEvent.change(screen.getByLabelText('Server port'), { target: { value: '' } });
        fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'lab' } });
        fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '/inbox/lab' } });
        fireEvent.change(screen.getByLabelText('Server host key'), { target: { value: `SHA256:${'A'.repeat(43)}` } });
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        await waitFor(() =>
            expect(api.updateEndpoint).toHaveBeenCalledWith(
                'e1',
                expect.objectContaining({ resultsOut: { enabled: true, kind: 'sftp', host: 'files.example.org', folder: '/inbox/lab', username: 'lab', hostKey: `SHA256:${'A'.repeat(43)}`, scope: 'ordered' } }),
            ),
        );
    });

    test('a bridge that hasn’t sent its SSH key yet says how to get it', async () => {
        as('admin');
        renderAt('/interfaces');
        const row = (await screen.findByText('General Hospital EMR', { selector: 'strong' })).closest('tr');
        fireEvent.click(within(row).getByRole('button', { name: 'Edit' }));
        await screen.findByRole('option', { name: 'Ward PC' });
        fireEvent.change(screen.getByLabelText('Send by'), { target: { value: 'sftp' } });
        expect(screen.getByText(/hasn’t sent its key yet/)).toBeInTheDocument();
    });

    test('admins process a waiting message again', async () => {
        as('admin');
        api.reprocessMessage.mockResolvedValue({ status: 'matched', accessions: ['261211-0004'], problem: null });
        renderAt('/interfaces');
        const row = (await screen.findByText(/XYZ isn’t in the catalogue/)).closest('tr');
        fireEvent.click(within(row).getByRole('button', { name: 'Process again' }));
        await waitFor(() => expect(api.reprocessMessage).toHaveBeenCalledWith('m1'));
        expect(await screen.findByText('Processed again.')).toBeInTheDocument();
    });
});

describe('EMR messages in the message log', () => {
    test('show the tests, and admins can set one aside', async () => {
        as('admin');
        api.fetchMessage.mockResolvedValue({
            message: { ...waiting, type: 'ORM^O01', controlId: 'O7', sender: 'HIS|GENERAL', counts: { results: 2, matched: 1, unmatched: 1, qc: 0 } },
            tests: [
                { control: 'NW', placer: 'PL-30', code: 'CBC', urgent: true },
                { control: 'NW', placer: 'PL-31', code: 'XYZ', urgent: false },
            ],
            unmatched: [],
        });
        api.setAsideMessage.mockResolvedValue({ status: 'resolved' });
        renderAt('/messages/m1');
        expect(await screen.findByRole('heading', { name: 'Orders from General Hospital EMR' })).toBeInTheDocument();
        const table = screen.getByRole('region', { name: 'Tests' });
        expect(within(table).getByText('PL-31')).toBeInTheDocument();
        expect(within(table).getByText('Urgent')).toBeInTheDocument();
        const setAside = screen.getByRole('button', { name: 'Set aside' });
        expect(setAside).toBeDisabled();
        fireEvent.change(screen.getByLabelText('Why (for example, ordered by hand)'), { target: { value: 'Ordered by hand' } });
        fireEvent.click(setAside);
        await waitFor(() => expect(api.setAsideMessage).toHaveBeenCalledWith('m1', 'Ordered by hand'));
    });

    test('the log shows results sent to EMRs', async () => {
        as('technician');
        api.fetchMessages.mockResolvedValue({
            messages: [{ _id: 'o1', direction: 'out', channel: 'mllp', endpoint: 'e1', endpointName: 'General Hospital EMR', status: 'acknowledged', specimenIds: ['PL-30'], accessions: ['261211-0007'], createdAt: '2026-12-11T10:15:00Z' }],
            more: false,
        });
        renderAt('/messages');
        fireEvent.change(await screen.findByLabelText('Direction'), { target: { value: 'out' } });
        await waitFor(() => expect(api.fetchMessages).toHaveBeenLastCalledWith({ direction: 'out' }));
        expect((await screen.findAllByText('Acknowledged')).some((el) => el.closest('tr'))).toBe(true);
        expect(screen.getByRole('option', { name: 'Refused' })).toBeInTheDocument();
    });

    test('the log can show EMR orders only', async () => {
        as('technician');
        renderAt('/messages');
        fireEvent.change(await screen.findByLabelText('Source'), { target: { value: 'mllp' } });
        await waitFor(() => expect(api.fetchMessages).toHaveBeenLastCalledWith({ channel: 'mllp' }));
        expect((await screen.findAllByText('General Hospital EMR')).length).toBeGreaterThan(0);
    });
});
