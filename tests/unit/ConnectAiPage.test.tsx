import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLE_CAPABILITIES } from '@/lib/permissions/definitions';
import type { Capability, Role } from '@/lib/permissions/types';

const state = vi.hoisted(() => ({ role: 'owner' as string | null, loading: false, selected: true }));
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ loading: state.loading, selectedRestaurant: state.selected ? { restaurant_id: 'r-1', role: state.role, restaurant: { name: 'Test Bistro' } } : null }),
}));
vi.mock('@/hooks/usePermissions', () => ({
  usePermissions: () => ({
    role: state.role,
    hasCapability: (c: Capability) => (ROLE_CAPABILITIES[state.role as Role] ?? []).includes(c),
  }),
}));
vi.mock('@/components/integrations/ConnectedAppsList', () => ({ ConnectedAppsList: () => <p>connected apps list</p> }));

import ConnectAi from '@/pages/ConnectAi';
import { CONNECTOR_URL } from '@/lib/connectorUrl';

const show = () => render(<MemoryRouter><ConnectAi /></MemoryRouter>);

beforeEach(() => Object.assign(state, { role: 'owner', loading: false, selected: true }));

describe('the page "Use Claude or ChatGPT"', () => {
  it('shows the address, the steps, the questions, the access and the disconnect part', () => {
    show();
    expect(screen.getByRole('heading', { level: 1, name: 'Use Claude or ChatGPT' })).toBeInTheDocument();
    expect(screen.getByText(CONNECTOR_URL)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the connector address' })).toBeInTheDocument();
    for (const name of [/copy this address/i, /add easyshifthq/i, /first question/i, /see and change/i, /how to disconnect/i]) {
      expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
    expect(screen.getByText('connected apps list')).toBeInTheDocument();
    expect(screen.getByText('Test Bistro')).toBeInTheDocument();
  });

  it('shows the Claude steps first, and the ChatGPT steps after a key press on the tab', async () => {
    show();
    const claude = screen.getByRole('tab', { name: 'Claude' });
    expect(claude).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('link', { name: /connectors page of claude/i })).toHaveAttribute('href', 'https://claude.ai/customize/connectors');
    claude.focus();
    await userEvent.keyboard('{ArrowRight}');
    const panel = screen.getByRole('tabpanel', { name: 'ChatGPT' });
    expect(within(panel).getByText('Create as a plugin')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: /plugins page of chatgpt/i })).toHaveAttribute('href', 'https://chatgpt.com/plugins');
  });

  it('shows an owner what can change', () => {
    show();
    expect(screen.getByText('Employees and time punches')).toBeInTheDocument();
    expect(screen.getByText(/show you a preview and to ask you for a yes/i)).toBeInTheDocument();
  });

  it('tells a chef collaborator that the connector can only read', () => {
    state.role = 'collaborator_chef';
    show();
    expect(screen.getByText(/your role can only read/i)).toBeInTheDocument();
    expect(screen.queryByText('Journal entries')).not.toBeInTheDocument();
    expect(screen.queryByText(/profit and loss/i)).not.toBeInTheDocument();
  });

  it.each(['staff', 'kiosk'])('refuses the role %s', (role) => {
    state.role = role;
    show();
    expect(screen.getByText('You cannot use Claude or ChatGPT here.')).toBeInTheDocument();
    expect(screen.queryByText(CONNECTOR_URL)).not.toBeInTheDocument();
  });

  it('shows the loading state and the empty state', () => {
    state.loading = true;
    const { unmount } = show();
    expect(screen.getByRole('status', { name: 'The page loads' })).toBeInTheDocument();
    unmount();
    Object.assign(state, { loading: false, selected: false });
    show();
    expect(screen.getByText('Select a restaurant to see this page.')).toBeInTheDocument();
  });
});
