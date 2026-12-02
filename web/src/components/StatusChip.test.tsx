import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { StatusChip, EmptyState, formatMoney, formatCompactMoney } from './StatusChip';
import { ConflictDialog } from './ConflictDialog';
import { roleLabel, isRouteAllowed } from '../lib/roles';

describe('ClientSphere UI Components', () => {
  it('renders StatusChip with icon and text and formats money with 2 decimals', () => {
    render(<StatusChip status="Closed Won" />);
    expect(screen.getByText('Closed Won')).toBeInTheDocument();
    expect(formatMoney('125000.50')).toBe('$125,000.50');
    expect(formatMoney('***')).toBe('***');
    expect(formatCompactMoney(125000)).toBe('$125k');
    expect(roleLabel('crm_admin')).toBe('Workspace Admin');
    expect(roleLabel('sales_rep', true)).toBe('Sales Rep');
    expect(isRouteAllowed('/settings', 'crm_admin')).toBe(true);
    expect(isRouteAllowed('/settings', 'sales_rep')).toBe(false);
    expect(isRouteAllowed('/leads', 'support_user')).toBe(false);
    expect(isRouteAllowed('/pipeline', 'marketing_user')).toBe(false);
    expect(isRouteAllowed('/contacts', 'crm_admin')).toBe(false);
  });

  it('renders EmptyState with one sentence and action callback', () => {
    const onAction = vi.fn();
    render(<EmptyState message="No leads found." actionLabel="Create Lead" onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Create Lead' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('renders 409 ConflictDialog and invokes Keep mine / Take theirs', () => {
    const keep = vi.fn();
    const take = vi.fn();
    render(
      <ConflictDialog
        open={true}
        currentVersion={4}
        onKeepMine={keep}
        onTakeTheirs={take}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByText(/version 4/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Keep mine/i }));
    fireEvent.click(screen.getByRole('button', { name: /Take theirs/i }));
    expect(keep).toHaveBeenCalledTimes(1);
    expect(take).toHaveBeenCalledTimes(1);
  });
});
