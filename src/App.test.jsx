import { fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';
import { normalizeSubmission } from './lib/api';

test('shows the lab orders worklist with navigation', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: /lab orders/i })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /enter results/i }).length).toBeGreaterThan(0);
});

test('report form flags missing required fields instead of submitting', () => {
    render(<App />);
    const row = screen.getByText('Jane Smith').closest('tr');
    fireEvent.click(within(row).getByRole('button', { name: /enter results/i }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Semen Examination')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: /save report/i }));

    expect(within(dialog).getAllByText('Required')).toHaveLength(6);
    expect(within(dialog).getByLabelText(/abstinence/i)).toHaveAttribute('aria-invalid', 'true');
    // The report date is pre-filled, so it is not flagged.
    expect(within(dialog).getByLabelText(/report date/i)).not.toHaveAttribute('aria-invalid');
});

test('normalizeSubmission reads both stored record shapes', () => {
    const older = normalizeSubmission({ templateName: 'Blood Test', formData: { Name: 'A', 'Lab ID': '1', Date: '2024-08-10', Hemoglobin: '13' } }, 0);
    expect(older).toMatchObject({ patientName: 'A', labID: '1', results: [['Hemoglobin', '13']] });
    expect(older.date.getDate()).toBe(10);

    const newer = normalizeSubmission({ templateName: 'Blood Test', date: '2024-09-01T10:00:00Z', formData: { patientName: 'B', labID: '2', caseID: '3' } }, 1);
    expect(newer).toMatchObject({ patientName: 'B', labID: '2', caseID: '3', results: [] });
    expect(newer.date).toBeInstanceOf(Date);
});
