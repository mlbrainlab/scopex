import { render, screen } from '@testing-library/react';
import App from './App';

test('renders the navigation and the lab orders page', () => {
    render(<App />);
    expect(screen.getByRole('link', { name: /dashboard/i })).toBeInTheDocument();
    expect(screen.getByText(/lab orders/i)).toBeInTheDocument();
});
