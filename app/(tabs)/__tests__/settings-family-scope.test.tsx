/**
 * Family scoping of the Settings child list and CSV export, run against **real SQL**.
 *
 * The export reads the child — and then that child's whole exposure history —
 * by `selectedChildId` alone. That id comes from MMKV, and nothing on this
 * screen repairs it against the signed-in family (only the tab layout does,
 * on focus). On a shared device after Sign Out and Join Family, a stale id is
 * enough to hand the other family's feeding history to the share sheet under
 * this parent's name. `createMockDb` never evaluates a `where`, so the guard
 * is only observable here, through `createSqliteDb()` + `seedTwoFamilies`.
 */
import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import { Alert, Share } from 'react-native';
import { createSqliteDb, seedTwoFamilies } from '@/src/test-utils/sqlite-db';
import { SafeArea, click } from '@/src/test-utils/screen-helpers';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void) => {
    const { useEffect } = jest.requireActual('react');
    useEffect(cb, [cb]);
  },
}));

let mockSqlite: ReturnType<typeof createSqliteDb>;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockSqlite.db;
  },
}));

import SettingsScreen from '../settings';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';

async function renderSettings() {
  await act(async () => {
    render(
      <SafeArea>
        <SettingsScreen />
      </SafeArea>
    );
  });
  await waitFor(() => expect(screen.getByText('Settings')).toBeTruthy());
}

describe('SettingsScreen family scoping (real SQL)', () => {
  let alertSpy: jest.SpyInstance;
  let shareSpy: jest.SpyInstance;

  beforeEach(() => {
    mockSqlite = createSqliteDb();
    seedTwoFamilies(mockSqlite.raw);
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
    useAuthStore.getState().login({
      userId: 'u1',
      familyId: 'f1',
      email: 'a@x.app',
      displayName: 'A',
    });
  });

  afterEach(() => {
    alertSpy.mockRestore();
    shareSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  // Every row in the Family card carries Rename and Delete, and Delete
  // cascades the child's whole exposure history. Listing another family's
  // child there puts that history one confirm away from this parent.
  it("lists only the signed-in family's children, with no actions on another family's", async () => {
    await renderSettings();

    await waitFor(() => expect(screen.getByLabelText('Delete Emma')).toBeTruthy());
    expect(screen.getByLabelText('Delete Leo')).toBeTruthy();
    expect(screen.queryByLabelText('Delete Other')).toBeNull();
    expect(screen.queryByLabelText('Rename Other')).toBeNull();
  });

  it("exports the signed-in family's own selected child", async () => {
    useChildStore.getState().selectChild('c1');
    await renderSettings();

    await click("Export Emma's data as CSV");

    await waitFor(() => expect(shareSpy).toHaveBeenCalled());
    const { title, message } = shareSpy.mock.calls[0][0] as { title: string; message: string };
    expect(title).toMatch(/^tonguetutor-emma-\d{8}\.csv$/);
    expect(message).toContain('Apple');
    expect(message).toContain('Pear');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("refuses to export another family's child left selected in the store", async () => {
    useChildStore.getState().selectChild('c9');
    await renderSettings();

    await click('Export data as CSV');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('No child selected');
    // Sharing here would send family f2's Kiwi history to a therapist as if
    // it were this parent's child's.
    expect(shareSpy).not.toHaveBeenCalled();
  });

  // The code is the parent's only way back into this family after signing
  // out, so it must be this family's: f2's code would join them to strangers.
  it("shows the signed-in family's invite code in the Sign Out confirm", async () => {
    // Signed in to f2, the second family seeded: an unscoped read returns f1's
    // row first, so this fails if the predicate is dropped.
    useAuthStore.getState().login({ userId: 'u9', familyId: 'f2', email: 'b@x.app', displayName: 'B' });
    await renderSettings();

    await click('Sign out');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const [title, message] = alertSpy.mock.calls[0] as [string, string];
    expect(title).toBe('Sign Out');
    expect(message).toContain('GHJKLM');
    expect(message).not.toContain('ABCDEF');
  });
});
