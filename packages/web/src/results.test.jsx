import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import App from './App';

// Result entry, review and the patient report. All data is synthetic.
const auth = vi.hoisted(() => ({ session: null }));
vi.mock('./lib/auth', async (importOriginal) => {
    const real = await importOriginal();
    return {
        ...real,
        authClient: {
            useSession: () => ({ data: auth.session, isPending: false }),
            signIn: { email: vi.fn() },
            signOut: vi.fn(),
            admin: { listUsers: vi.fn(async () => ({ data: { users: [] } })) },
        },
    };
});

const api = vi.hoisted(() => ({}));
vi.mock('./lib/api', async (importOriginal) => {
    const real = await importOriginal();
    Object.assign(api, {
        fetchOrder: vi.fn(),
        fetchReport: vi.fn(),
        saveReport: vi.fn(),
        submitReport: vi.fn(),
        verifyReport: vi.fn(),
        sendBackReport: vi.fn(),
        fetchReviewQueue: vi.fn(),
        fetchPatientReport: vi.fn(),
        markReportPrinted: vi.fn(),
        sendOrderResults: vi.fn(),
    });
    return { ...real, ...api };
});

// Verifiers and admins have two-factor sign-in on, as they must.
const user = (role, extra = {}) => ({ user: { id: `u-${role}`, name: `Test ${role}`, email: `${role}@lab.test`, role, twoFactorEnabled: role !== 'technician', ...extra } });
const patient = { _id: 'p1', mrn: 'T-1', familyName: 'Testperson', givenName: 'Alex', dob: '1980-04-02', sex: 'F' };
const cbc = {
    code: 'CBC',
    name: 'Blood Test',
    color: 2,
    analytes: [
        {
            key: 'Hemoglobin',
            label: 'Hemoglobin',
            type: 'numeric',
            unit: 'g/dL',
            required: true,
            criticalLow: 7,
            refRanges: [{ sex: 'F', ageFromDays: 6570, low: 12, high: 15.5 }],
        },
        { key: 'Blood', label: 'Blood', type: 'choice', choices: ['Absent', 'Present'], normalChoices: ['Absent'] },
    ],
};
const order = { _id: 'o1', accession: '261208-0001', status: 'in_progress', priority: 'routine', panels: [{ code: 'CBC', name: 'Blood Test', color: 2 }], createdBy: { name: 'Test technician' }, createdAt: '2026-12-08T09:00:00Z' };
const specimen = { _id: 's1', barcode: '261208000101', index: 1, containerType: 'EDTA tube (lavender)', panelCodes: ['CBC'], status: 'received', receivedAt: '2026-12-08T10:00:00Z', labelsPrinted: 1 };
const submitted = {
    _id: 'r1',
    rev: 3,
    status: 'awaiting_review',
    panel: order.panels[0],
    versions: [
        {
            n: 1,
            values: [{ key: 'Hemoglobin', label: 'Hemoglobin', type: 'numeric', value: '6.5', unit: 'g/dL', refRange: { low: 12, high: 15.5 }, flag: 'LL' }],
            comment: '',
            editors: [{ id: 'u-technician', name: 'Test technician' }],
            enteredBy: { id: 'u-technician', name: 'Test technician' },
            submittedAt: '2026-12-08T11:00:00Z',
        },
    ],
};
const reportDetail = (overrides = {}) => ({
    report: null,
    order,
    patient,
    specimen,
    panel: cbc,
    patientContext: { sex: 'F', ageDays: 46 * 365 },
    previous: null,
    twoPersonVerification: true,
    enteredByMe: false,
    ...overrides,
});

function renderAt(path) {
    window.history.pushState({}, '', path);
    return render(<App />);
}

beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    api.fetchOrder.mockResolvedValue({ order, patient, specimens: [specimen], reports: [] });
    api.fetchReport.mockResolvedValue(reportDetail());
    api.submitReport.mockResolvedValue({ report: submitted, missing: [], invalid: [] });
    api.verifyReport.mockResolvedValue({ report: { ...submitted, status: 'released' } });
    api.fetchReviewQueue.mockResolvedValue([]);
    api.markReportPrinted.mockResolvedValue({});
    auth.session = user('technician');
});

test('result entry previews flags from the patient’s range and critical limits, then submits', async () => {
    renderAt('/orders/261208-0001');
    fireEvent.click(await screen.findByRole('button', { name: 'Enter results' }));
    const drawer = await screen.findByRole('dialog');
    const hb = await within(drawer).findByLabelText(/Hemoglobin/);
    expect(within(drawer).getByText('Reference range 12–15.5')).toBeInTheDocument();

    fireEvent.change(hb, { target: { value: '11' } });
    expect(within(drawer).getByText('Low')).toBeInTheDocument();
    expect(within(drawer).queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.change(hb, { target: { value: '6,5' } });
    expect(within(drawer).getByText('Critically low')).toBeInTheDocument();
    expect(within(drawer).getByRole('alert')).toHaveTextContent('Critical values: Hemoglobin');

    fireEvent.change(within(drawer).getByLabelText('Blood'), { target: { value: 'Present' } });
    expect(within(drawer).getByText('Abnormal')).toBeInTheDocument();

    fireEvent.click(within(drawer).getByRole('button', { name: 'Submit for review' }));
    await waitFor(() => expect(api.submitReport).toHaveBeenCalledWith('261208-0001', 'CBC', { values: { Hemoglobin: '6,5', Blood: 'Present' }, comment: '', rev: 0 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
});

test('a refused submission marks the fields the server names', async () => {
    api.submitReport.mockRejectedValue({ response: { status: 400, data: { error: 'Some required results are missing', code: 'missing', fields: ['Hemoglobin'] } } });
    renderAt('/orders/261208-0001');
    fireEvent.click(await screen.findByRole('button', { name: 'Enter results' }));
    const drawer = await screen.findByRole('dialog');
    fireEvent.click(await within(drawer).findByRole('button', { name: 'Submit for review' }));
    await waitFor(() => expect(within(drawer).getByLabelText(/Hemoglobin/)).toHaveAttribute('aria-invalid', 'true'));
    expect(within(drawer).getByText('Required')).toBeInTheDocument();
});

test('technicians have no review queue', async () => {
    renderAt('/review');
    expect(await screen.findByText('Not available')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Review' })).not.toBeInTheDocument();
});

test('verifiers can’t verify results they entered while two-person verification is on', async () => {
    auth.session = user('verifier');
    api.fetchReport.mockResolvedValue(reportDetail({ report: submitted, enteredByMe: true }));
    renderAt('/review/261208-0001/CBC');
    expect(await screen.findByText(/someone else has to verify them/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Verify and release' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send back' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Critical values: Hemoglobin');
});

test('a second person verifies and releases, with the previous result alongside', async () => {
    auth.session = user('verifier');
    const previous = { accession: '261101-0004', releasedAt: '2026-11-01T12:00:00Z', values: [{ key: 'Hemoglobin', value: '12.9', flag: 'N' }] };
    api.fetchReport.mockResolvedValue(reportDetail({ report: submitted, previous }));
    renderAt('/review/261208-0001/CBC');
    expect(await screen.findByText('12.9')).toBeInTheDocument();
    expect(screen.getByText(/Previous results from order 261101-0004/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Verify and release' }));
    await waitFor(() => expect(api.verifyReport).toHaveBeenCalledWith('261208-0001', 'CBC', 3, undefined));
});

test('when the lab asks for signatures, releasing needs the verifier’s password; a wrong one keeps the drawer open', async () => {
    auth.session = user('verifier');
    api.fetchReport.mockResolvedValue(reportDetail({ report: submitted, signAtVerification: true }));
    api.verifyReport.mockRejectedValueOnce({ response: { status: 403, data: { code: 'wrong_password', attemptsLeft: 4 } } });
    renderAt('/review/261208-0001/CBC');
    fireEvent.click(await screen.findByRole('button', { name: 'Verify and release' }));
    expect(api.verifyReport).not.toHaveBeenCalled();
    expect(await screen.findByText(/I reviewed these results and approve their release/)).toBeInTheDocument();
    const sign = screen.getByRole('button', { name: 'Sign and release' });
    expect(sign).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Your password/), { target: { value: 'wrong-one' } });
    fireEvent.click(sign);
    expect(await screen.findByText(/4 tries left/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Your password/)).toHaveValue('');

    fireEvent.change(screen.getByLabelText(/Your password/), { target: { value: 'right-one' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign and release' }));
    await waitFor(() => expect(api.verifyReport).toHaveBeenLastCalledWith('261208-0001', 'CBC', 3, 'right-one'));
});

test('in demo mode, a test account’s password is filled in for signing', async () => {
    auth.session = user('verifier');
    api.fetchReport.mockResolvedValue(reportDetail({ report: submitted, signAtVerification: true }));
    api.verifyReport.mockResolvedValue({});
    const accounts = [{ email: 'verifier@lab.test', name: 'Demo Verifier', role: 'verifier', password: 'demo-pass-1234' }];
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ accounts }) })));
    try {
        renderAt('/review/261208-0001/CBC');
        fireEvent.click(await screen.findByRole('button', { name: 'Verify and release' }));
        expect(await screen.findByText(/password is filled in for you/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Your password/)).toHaveValue('demo-pass-1234');
        fireEvent.click(screen.getByRole('button', { name: 'Sign and release' }));
        await waitFor(() => expect(api.verifyReport).toHaveBeenLastCalledWith('261208-0001', 'CBC', 3, 'demo-pass-1234'));
    } finally {
        vi.unstubAllGlobals();
    }
});

test('the patient report prints released results and marks a correction', async () => {
    api.fetchPatientReport.mockResolvedValue({
        lab: { labName: 'Example Test Lab', reportFooter: 'Synthetic footer' },
        order: { ...order, clinician: 'Dr Example' },
        patient,
        tests: [
            {
                panel: order.panels[0],
                specimen,
                released: true,
                corrected: true,
                originalReleasedAt: '2026-12-08T12:00:00Z',
                version: {
                    n: 2,
                    values: [{ key: 'Hemoglobin', label: 'Hemoglobin', value: '9.8', unit: 'g/dL', refRange: { low: 12, high: 15.5 }, flag: 'L' }],
                    comment: '',
                    enteredBy: { name: 'Test technician' },
                    verifiedBy: { name: 'Test verifier' },
                    verifiedAt: '2026-12-08T15:00:00Z',
                    signature: { method: 'password', meaning: 'reviewed_and_approved_for_release', at: '2026-12-08T15:00:00Z' },
                    correctionReason: 'Wrong tube loaded',
                },
            },
            { panel: { code: 'STOOL', name: 'Stool Examination' }, released: false },
        ],
    });
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderAt('/print/report/261208-0001');
    expect(await screen.findByText('Example Test Lab')).toBeInTheDocument();
    expect(screen.getByText('Corrected report.')).toBeInTheDocument();
    expect(screen.getByText(/Reason: Wrong tube loaded/)).toBeInTheDocument();
    expect(screen.getByText('9.8')).toBeInTheDocument();
    expect(screen.getByText('L')).toBeInTheDocument();
    expect(screen.getByText(/Verified and signed by Test verifier/)).toBeInTheDocument();
    expect(screen.getByText('Results to follow')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Print report' }));
    expect(print).toHaveBeenCalled();
    expect(api.markReportPrinted).toHaveBeenCalledWith('261208-0001');
    print.mockRestore();
});

test('the order shows the results sent to EMRs; admins send them again', async () => {
    const released = { ...submitted, status: 'released', releasedAt: '2026-12-08T12:00:00Z', versions: [{ ...submitted.versions[0], verifiedAt: '2026-12-08T12:00:00Z' }] };
    api.fetchOrder.mockResolvedValue({
        order,
        patient,
        specimens: [specimen],
        reports: [released],
        emr: { name: 'General Hospital EMR', placerTests: [{ panel: 'CBC', placer: 'PL-9', code: 'FBC' }] },
        deliveries: [{ _id: 'd1', endpointName: 'General Hospital EMR', panel: 'CBC', version: 1, status: 'failed', lastError: 'The EMR couldn’t be reached', queuedAt: '2026-12-08T12:00:00Z', failedAt: '2026-12-11T12:00:00Z' }],
    });
    api.sendOrderResults.mockResolvedValue({ queued: 1 });
    renderAt('/orders/261208-0001');
    const section = await screen.findByRole('region', { name: 'Results sent to EMRs' });
    expect(within(section).getByText('Didn’t arrive')).toBeInTheDocument();
    expect(within(section).getByText('The EMR couldn’t be reached')).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: 'Send results to EMRs' })).toBeNull();

    auth.session = user('admin');
    renderAt('/orders/261208-0001');
    const again = await screen.findAllByRole('button', { name: 'Send results to EMRs' });
    fireEvent.click(again[again.length - 1]);
    await waitFor(() => expect(api.sendOrderResults).toHaveBeenCalledWith('261208-0001'));
    expect(await screen.findByText('1 test queued to send.')).toBeInTheDocument();
});
