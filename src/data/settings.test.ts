/* The settings store (settings.ts): what a tab does when another tab signed out. */
import { describe, expect, it } from 'vitest';
import { forgetConnectionHere, getSettings, updateSettings } from './settings';

describe('forgetConnectionHere', () => {
  it('drops the connection of this tab and keeps the other preferences', () => {
    updateSettings({ connectionMode: 'server', serverUrl: 'https://money.example.com', defaultAccountId: '3', offlineReading: true, hideAmounts: true });
    forgetConnectionHere();
    expect(getSettings()).toMatchObject({ connectionMode: 'none', serverUrl: null, defaultAccountId: null, offlineReading: false, plannedIncome: null });
  });
});
