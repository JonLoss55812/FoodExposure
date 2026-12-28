/**
 * Screen tests for the Settings tab's Family card — specifically the
 * v0.5.139 Delete Child flow, the app's other irreversible cascade.
 *
 * Deleting a child discards every exposure that child ever logged, and the
 * flow then has to repair the store's selection: if the deleted child was
 * the selected one, `ensureSelection` must fall through to a remaining
 * child (or to null when none remain, where the dashboard's EmptyState
 * takes over). That repair is the part a hand-rolled
 * `if (selectedChildId === child.id) clear()` would get wrong, and until
 * now nothing exercised it through the screen at all.
 *
 * Seams follow `app/onboarding/__tests__/join.test.tsx`, plus one addition:
 * `useFocusEffect` is mocked to a plain `useEffect` so the focus-driven
 * load actually runs under the harness, and the screen is wrapped in a
 * `SafeAreaProvider` with static metrics — `SafeAreaView` throws without
 * one, so every tab screen test will need that wrapper.
 */
import React from 'react';
import { render, screen, waitFor, act, fireEvent } from '@testing-library/react';
import { Alert, Share } from 'react-native';
import { eq } from 'drizzle-orm';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import * as schema from '@/src/db/schema';
import { SafeArea, click, confirmAlert } from '@/src/test-utils/screen-helpers';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  // The real hook re-runs the callback on navigation focus; under the
  // harness the screen mounts once, so a plain effect is equivalent. The
  // latest callback is kept so a test can stand in for a second focus.
  useFocusEffect: (cb: () => void) => {
    const { useEffect } = jest.requireActual('react');
    mockFocus.callback = cb;
    useEffect(cb, [cb]);
  },
}));
const mockFocus: { callback: (() => void) | null } = { callback: null };

let mockDb: MockDb;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockDb.db;
  },
}));

import SettingsScreen from '../settings';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';
import { useSettingsStore } from '@/src/stores/settings-store';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { rgb, rgba, setMockTheme } from '@/src/test-utils/mock-theme';

const THEMES = [
  ['light', lightTheme],
  ['dark', darkTheme],
] as const;

const EMMA = { id: 'child-1', name: 'Emma', avatarEmoji: '👧' };
const NOAH = { id: 'child-2', name: 'Noah', avatarEmoji: '👦' };

async function renderWithChildren(children: unknown[]) {
  mockDb.queueSelect(children);
  await act(async () => {
    render(
      <SafeArea>
        <SettingsScreen />
      </SafeArea>
    );
  });
  await waitFor(() => expect(screen.getByText('Settings')).toBeTruthy());
}

describe('SettingsScreen — Delete Child (v0.5.139)', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useChildStore.getState().selectChild(EMMA.id);
  });

  afterEach(() => {
    alertSpy.mockRestore();
    errorSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  it('marks the screen title and each section title as a heading', async () => {
    await renderWithChildren([EMMA]);
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'Settings',
      'Profile',
      'Family',
      'Preferences',
      'Feeding Profile',
      'Data',
      'About',
    ]);
  });

  it('lists each child in the family with its own delete action', async () => {
    await renderWithChildren([EMMA, NOAH]);
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();
    expect(screen.getByLabelText('Delete Noah')).toBeTruthy();
  });

  it('names the child and its blast radius in the confirm alert', async () => {
    await renderWithChildren([EMMA, NOAH]);
    await click('Delete Emma');

    expect(alertSpy.mock.calls[0][0]).toBe('Delete Child?');
    expect(alertSpy.mock.calls[0][1]).toContain('Emma');
    expect(alertSpy.mock.calls[0][1]).toContain('permanently deleted');
  });

  it('deletes nothing when the parent cancels', async () => {
    await renderWithChildren([EMMA, NOAH]);
    await click('Delete Emma');
    await confirmAlert(alertSpy, 'Cancel');

    expect(mockDb.writes).toHaveLength(0);
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();
    expect(useChildStore.getState().selectedChildId).toBe(EMMA.id);
  });

  it('runs the cascade, drops the row, and moves the selection to a survivor', async () => {
    await renderWithChildren([EMMA, NOAH]);
    await click('Delete Emma');
    await confirmAlert(alertSpy, 'Delete');

    // food_chains, then exposures, then the child row — the ordering itself
    // is pinned by cascade-delete.test.ts; here we pin that the screen runs
    // the cascade rather than a bare child delete that would orphan rows.
    expect(mockDb.writes.map((w) => w.kind)).toEqual(['delete', 'delete', 'delete']);
    await waitFor(() => expect(screen.queryByLabelText('Delete Emma')).toBeNull());
    expect(screen.getByLabelText('Delete Noah')).toBeTruthy();
    // The deleted child was the selected one, so the selection must move.
    expect(useChildStore.getState().selectedChildId).toBe(NOAH.id);
  });

  it('clears the selection when the last child is deleted', async () => {
    await renderWithChildren([EMMA]);
    await click('Delete Emma');
    await confirmAlert(alertSpy, 'Delete');

    await waitFor(() => expect(useChildStore.getState().selectedChildId).toBeNull());
  });

  it('leaves the selection alone when a different child is deleted', async () => {
    await renderWithChildren([EMMA, NOAH]);
    await click('Delete Noah');
    await confirmAlert(alertSpy, 'Delete');

    await waitFor(() => expect(screen.queryByLabelText('Delete Noah')).toBeNull());
    expect(useChildStore.getState().selectedChildId).toBe(EMMA.id);
  });

  it('keeps the row in a retryable state when the cascade fails', async () => {
    await renderWithChildren([EMMA, NOAH]);
    const failing = createMockDb();
    failing.failReads();
    // Make the cascade's first delete reject, leaving the child row present.
    (failing.db as { delete: unknown }).delete = () => ({
      where: () => Promise.reject(new Error('delete failed')),
    });
    mockDb = failing;

    await click('Delete Emma');
    await confirmAlert(alertSpy, 'Delete');

    await waitFor(() => expect(alertSpy).toHaveBeenCalledTimes(2));
    expect(alertSpy.mock.calls[1][0]).toBe('Error');
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();
    expect(useChildStore.getState().selectedChildId).toBe(EMMA.id);

    // Retryable means the retry gets through: a latch still held after the
    // failure would leave every Delete button on this screen dead.
    mockDb = createMockDb();
    alertSpy.mockClear();
    await click('Delete Emma');
    await confirmAlert(alertSpy, 'Delete');

    await waitFor(() => expect(screen.queryByLabelText('Delete Emma')).toBeNull());
    expect(mockDb.writes).toHaveLength(3);
  });

  it('renders no delete rows when the family has no children', async () => {
    await renderWithChildren([]);
    expect(screen.queryByLabelText('Delete Emma')).toBeNull();
    expect(screen.getByLabelText('Add child')).toBeTruthy();
  });
});

/**
 * The CSV export is the only surface where a parent's logged data leaves the
 * app — it is how a feeding therapist receives the exposure history, and
 * NEXT_STEPS names it as the documented sharing path. The screen half of it
 * (child-name lookup, then the share sheet) shipped unverified: the helpers
 * in `src/lib/export.ts` are unit-tested, but nothing checked that the screen
 * feeds them the *selected* child, or that a failed read is reported rather
 * than producing a silently empty export.
 *
 * `Share.share` is spied rather than stubbed out of the module, so these
 * exercise the real `exportChildData` -> `fetchExportRows` ->
 * `formatExposuresCsv` chain against the mock db.
 */
describe('SettingsScreen — Export Data', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;
  let shareSpy: jest.SpyInstance;

  const EXPOSURE_ROW = {
    occurredAt: new Date('2026-05-10T12:00:00Z'),
    foodName: 'Broccoli',
    category: 'vegetable',
    isSafeFood: false,
    stage: 'taste',
    rating: 4,
    preparation: 'steamed',
    texture: 'soft',
    temperature: 'warm',
    mealType: 'dinner',
    setting: 'home',
    notes: 'ate two florets',
  };

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    shareSpy = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction' } as never);
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useChildStore.getState().selectChild(EMMA.id);
  });

  afterEach(() => {
    alertSpy.mockRestore();
    errorSpy.mockRestore();
    shareSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  it('shares a CSV of the selected child\'s exposures, named after that child', async () => {
    await renderWithChildren([EMMA, NOAH]);
    mockDb.queueSelect([{ name: 'Emma' }]); // the child-name lookup
    mockDb.queueSelect([EXPOSURE_ROW]); // fetchExportRows

    await click("Export Emma's data as CSV");

    await waitFor(() => expect(shareSpy).toHaveBeenCalled());
    const { title, message } = shareSpy.mock.calls[0][0] as {
      title: string;
      message: string;
    };
    // The filename carries the child's name, so a therapist receiving two
    // exports from the same parent can tell them apart.
    expect(title).toMatch(/^tonguetutor-emma-\d{8}\.csv$/);
    expect(message).toContain('Broccoli');
    expect(message).toContain('taste');
    expect(message).toContain('ate two florets');
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it("passes the child's date of birth through, so each row carries an age_months cell", async () => {
    await renderWithChildren([EMMA]);
    // EXPOSURE_ROW is 2026-05-10 12:00Z; a 2025-01-01 birth is 16 months old
    // on that date in every zone (the instant is mid-day on the 10th UTC).
    mockDb.queueSelect([{ name: 'Emma', dateOfBirth: '2025-01-01' }]);
    mockDb.queueSelect([EXPOSURE_ROW]);

    await click("Export Emma's data as CSV");

    await waitFor(() => expect(shareSpy).toHaveBeenCalled());
    const { message } = shareSpy.mock.calls[0][0] as { message: string };
    const lines = message.trim().split('\n');
    expect(lines[0].endsWith(',age_months')).toBe(true);
    expect(lines[1].endsWith(',16')).toBe(true);
  });

  it('tells the parent there is nothing to export instead of sharing an empty file', async () => {
    await renderWithChildren([EMMA]);
    mockDb.queueSelect([{ name: 'Emma' }]);
    mockDb.queueSelect([]); // Emma has no exposures yet

    await click("Export Emma's data as CSV");

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const [title, body] = alertSpy.mock.calls[0];
    expect(title).toBe('Nothing to export yet');
    expect(body).toContain('Emma');
    expect(shareSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('refuses to export when no child is selected, without reading anything', async () => {
    // Cleared before mount: a post-mount clear does not reach the handler's
    // closure under this harness, and the read count would be ambiguous.
    useChildStore.getState().clear();
    await renderWithChildren([EMMA]);
    const readsBefore = mockDb.selectCount();

    await click('Export data as CSV');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('No child selected');
    // A read scoped to a null childId would quietly return every child's
    // rows — one family's whole history in a file labelled as one child's.
    expect(mockDb.selectCount()).toBe(readsBefore);
    expect(shareSpy).not.toHaveBeenCalled();
  });

  it('reports a failed read instead of sharing an empty file', async () => {
    await renderWithChildren([EMMA]);
    mockDb.failReads();

    await click("Export Emma's data as CSV");

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Export failed');
    // Sharing a header-only CSV here would look to a therapist exactly like
    // a parent who has logged nothing.
    expect(shareSpy).not.toHaveBeenCalled();
  });

  it("does not show a failed query's SQL and bound values in the alert", async () => {
    await renderWithChildren([EMMA]);
    // drizzle's DrizzleQueryError message: the SQL, then the values it bound.
    mockDb.failReads(
      new Error('Failed query: select "name" from "children" where "id" = ?\nparams: c-emma-id')
    );

    await click("Export Emma's data as CSV");

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const [title, body] = alertSpy.mock.calls[0];
    expect(title).toBe('Export failed');
    expect(body).not.toMatch(/Failed query|params:|c-emma-id/);
    expect(body).toMatch(/try again/i);
  });

  it('stays retryable after a failure', async () => {
    await renderWithChildren([EMMA]);
    const failing = createMockDb();
    failing.failReads();
    (mockDb.db as { select: unknown }).select = (failing.db as { select: () => unknown }).select;

    await click("Export Emma's data as CSV");
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());

    // The latch is released in `finally`, so the second tap gets through.
    const restored = createMockDb();
    restored.queueSelect([{ name: 'Emma' }]);
    restored.queueSelect([EXPOSURE_ROW]);
    (mockDb.db as { select: unknown }).select = (restored.db as { select: () => unknown }).select;

    await click("Export Emma's data as CSV");
    await waitFor(() => expect(shareSpy).toHaveBeenCalled());
  });

  // Export covers only the child last picked on the dashboard, so the row has
  // to say which one before the tap, not only in the share-sheet title.
  it('names the selected child on the Export row', async () => {
    useChildStore.getState().selectChild(NOAH.id);
    await renderWithChildren([EMMA, NOAH]);

    expect(screen.getByText("Export Noah's Data (CSV)")).toBeTruthy();
    expect(screen.getByLabelText("Export Noah's data as CSV")).toBeTruthy();
  });

  it('falls back to the generic label when the selection is not in this family', async () => {
    useChildStore.getState().selectChild('child-from-another-family');
    await renderWithChildren([EMMA, NOAH]);

    expect(screen.getByText('Export Data (CSV)')).toBeTruthy();
    expect(screen.queryByText(/Export .+'s Data/)).toBeNull();
  });
});
/**
 * The Preferences card and the Sign Out button. Neither was covered, and the
 * Sign Out path is the one that matters: the v0.5.80 contract is that it calls
 * **both** `clearChildSelection()` and `logout()`. Dropping the first leaves
 * the previous family's `selectedChildId` in MMKV, which on a shared device
 * bleeds one family's exposure rows into the next person's first render until
 * `ensureSelection` self-heals against the new children list. That is a
 * privacy leak, it is a single line, and nothing pinned it through the screen.
 * `logout()` must also reset `isOnboarded` (also v0.5.80) or the onboarding
 * flow is skipped for the next person.
 */
describe('SettingsScreen — Preferences and Sign Out', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useAuthStore.setState({ isOnboarded: true });
    useChildStore.getState().selectChild(EMMA.id);
    useSettingsStore.setState({ theme: 'system', feedingProfile: 'typical' });
  });

  afterEach(() => {
    alertSpy.mockRestore();
    errorSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
    useSettingsStore.setState({ theme: 'system', feedingProfile: 'typical' });
  });

  it('persists a theme choice to the settings store', async () => {
    await renderWithChildren([EMMA]);
    expect(useSettingsStore.getState().theme).toBe('system');

    await click('Theme: Dark');
    expect(useSettingsStore.getState().theme).toBe('dark');

    await click('Theme: Light');
    expect(useSettingsStore.getState().theme).toBe('light');
  });

  it('persists a feeding profile choice, which drives the acceptance threshold', async () => {
    // Not cosmetic: the profile is what `getThresholdForProfile` reads, so it
    // moves the 15/20/30 target every per-food progress bar is measured against.
    await renderWithChildren([EMMA]);
    expect(useSettingsStore.getState().feedingProfile).toBe('typical');

    await click('Profile: ARFID');
    expect(useSettingsStore.getState().feedingProfile).toBe('arfid');
  });

  it('asks for confirmation before signing out and changes nothing on cancel', async () => {
    await renderWithChildren([EMMA]);
    await click('Sign out');

    expect(alertSpy).toHaveBeenCalled();
    expect(alertSpy.mock.calls[0][0]).toBe('Sign Out');
    await confirmAlert(alertSpy, 'Cancel');

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useChildStore.getState().selectedChildId).toBe(EMMA.id);
  });

  it('clears the child selection as well as the auth state on confirm', async () => {
    await renderWithChildren([EMMA]);
    await click('Sign out');
    await confirmAlert(alertSpy, 'Sign Out');

    const auth = useAuthStore.getState();
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.userId).toBeNull();
    expect(auth.familyId).toBeNull();
    // The load-bearing half. A stale selectedChildId survives sign-out in
    // MMKV and points at the *previous* family's child.
    expect(useChildStore.getState().selectedChildId).toBeNull();
  });

  it('resets isOnboarded so the next person re-runs onboarding', async () => {
    await renderWithChildren([EMMA]);
    expect(useAuthStore.getState().isOnboarded).toBe(true);

    await click('Sign out');
    await confirmAlert(alertSpy, 'Sign Out');

    // Every screen gate reads `!isAuthenticated || !isOnboarded`; leaving this
    // true would still redirect today, but a future surface gating on
    // isOnboarded alone would silently skip the add-child step.
    expect(useAuthStore.getState().isOnboarded).toBe(false);
  });

  // A bare "Are you sure?" hid that signing out leaves no way back except
  // Join Family with an invite code no other screen shows.
  it('puts the family invite code in the confirm, so the parent can get back in', async () => {
    await renderWithChildren([EMMA]);
    mockDb.queueSelect([{ inviteCode: 'K7P2QX' }]);

    await click('Sign out');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][1]).toContain('Invite code: K7P2QX');
  });

  it('still warns, and still signs out on confirm, when the code cannot be read', async () => {
    await renderWithChildren([EMMA]);
    mockDb.failReads();

    await click('Sign out');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][1]).toMatch(/invite code could not be loaded/);
    await confirmAlert(alertSpy, 'Sign Out');
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useChildStore.getState().selectedChildId).toBeNull();
  });
});

/**
 * Rename a child in place, from the Settings → Family card.
 *
 * `children.name` was the last permanent-or-destructive field in the app.
 * Foods became renameable in v0.5.145 and every field on an exposure became
 * correctable across v0.5.167–v0.5.171, but a mistyped child name could only
 * be "fixed" by Delete Child, which cascades away every exposure that child
 * has ever logged — the exact history the 15/20/30 acceptance threshold is
 * counted from. The name is also what every child-facing surface renders:
 * the dashboard's ChildSelector, this card, and the therapist-facing CSV's
 * filename slug.
 */
describe('SettingsScreen — Rename Child', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useChildStore.getState().selectChild(EMMA.id);
  });

  afterEach(() => {
    alertSpy.mockRestore();
    errorSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  function nameInput() {
    return screen.getByLabelText("Child's name") as HTMLInputElement;
  }

  async function typeName(value: string) {
    await act(async () => {
      fireEvent.change(nameInput(), { target: { value } });
    });
  }

  // Tap-target floor. These actions are text-only, so without a min-height
  // their target is the line of text (~17pt) — and Delete sits one gap from
  // Rename. jsdom cannot compute layout, but react-native-web emits min-height
  // as a CSS rule that getComputedStyle does resolve.
  it('gives each text-only child-row action a 44pt tap target', async () => {
    await renderWithChildren([EMMA]);
    for (const label of ['Rename Emma', 'Delete Emma']) {
      expect(getComputedStyle(screen.getByLabelText(label)).minHeight).toBe('44px');
    }
    await click('Rename Emma');
    for (const label of ['Save name for Emma', 'Cancel renaming Emma']) {
      expect(getComputedStyle(screen.getByLabelText(label)).minHeight).toBe('44px');
    }
  });

  it('gives the theme and feeding profile chips a 44pt tap target', async () => {
    await renderWithChildren([EMMA]);
    for (const label of ['Theme: Light', 'Theme: Dark', 'Theme: System', 'Profile: ARFID']) {
      expect(getComputedStyle(screen.getByLabelText(label)).minHeight).toBe('44px');
    }
  });

  it('opens an editor seeded with the stored name, per child', async () => {
    await renderWithChildren([EMMA, NOAH]);
    expect(screen.getByLabelText('Rename Emma')).toBeTruthy();
    expect(screen.getByLabelText('Rename Noah')).toBeTruthy();
    // Closed until asked for.
    expect(screen.queryByLabelText("Child's name")).toBeNull();

    await click('Rename Emma');
    expect(nameInput().value).toBe('Emma');
    // Only the row that was opened.
    expect(screen.getByLabelText('Delete Noah')).toBeTruthy();
  });

  it('persists the trimmed name scoped to that child and closes', async () => {
    await renderWithChildren([EMMA, NOAH]);
    await click('Rename Emma');
    await typeName('  Emmaline  ');
    await click('Save name for Emma');

    expect(mockDb.writes).toHaveLength(1);
    const write = mockDb.writes[0];
    expect(write.kind).toBe('update');
    // The schema trims; a stored "  Emmaline  " would render with the padding
    // on every surface and slug oddly into the CSV filename.
    expect((write as { values: unknown }).values).toEqual({ name: 'Emmaline' });
    // Scoped to the row the user named — not the family, not the selection.
    expect((write as { where: unknown }).where).toEqual(eq(schema.children.id, EMMA.id));

    // The local patch follows, so the card does not need a reload to be right.
    await waitFor(() => expect(screen.getByLabelText('Rename Emmaline')).toBeTruthy());
    expect(screen.queryByLabelText("Child's name")).toBeNull();
    // The sibling row is untouched.
    expect(screen.getByText(/Noah/)).toBeTruthy();
  });

  it('rejects a whitespace-only name through the schema and writes nothing', async () => {
    await renderWithChildren([EMMA]);
    await click('Rename Emma');
    await typeName('   ');
    await click('Save name for Emma');

    expect(mockDb.writes).toHaveLength(0);
    expect(alertSpy.mock.calls[0][0]).toBe('Invalid Name');
    // Left open so the name can be corrected in place rather than retyped.
    expect(nameInput()).toBeTruthy();

    // ...and the correction must save: a latch stranded by the rejection
    // would drop this tap silently.
    await typeName('Emmaline');
    await click('Save name for Emma');
    expect(mockDb.writes).toHaveLength(1);
  });

  it('treats a draft equal to the stored name after trimming as a no-op', async () => {
    await renderWithChildren([EMMA]);
    await click('Rename Emma');
    await typeName('  Emma  ');
    await click('Save name for Emma');

    expect(mockDb.writes).toHaveLength(0);
    expect(alertSpy).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByLabelText("Child's name")).toBeNull());

    // A later real rename still goes through.
    await click('Rename Emma');
    await typeName('Emmaline');
    await click('Save name for Emma');
    expect(mockDb.writes).toHaveLength(1);
  });

  it('abandons the draft on cancel and reseeds from the stored name', async () => {
    await renderWithChildren([EMMA]);
    await click('Rename Emma');
    await typeName('Discarded');
    await click('Cancel renaming Emma');

    expect(mockDb.writes).toHaveLength(0);
    expect(screen.queryByLabelText("Child's name")).toBeNull();
    expect(screen.getByLabelText('Rename Emma')).toBeTruthy();

    await click('Rename Emma');
    expect(nameInput().value).toBe('Emma');
  });

  it('alerts and stays retryable when the write fails', async () => {
    await renderWithChildren([EMMA]);
    await click('Rename Emma');
    await typeName('Emmaline');

    // failReads() only covers reads; this screen's rename issues none.
    const dbRef = mockDb.db as { update: (...a: unknown[]) => unknown };
    const realUpdate = dbRef.update;
    let failed = false;
    dbRef.update = (...args: unknown[]) => {
      if (!failed) {
        failed = true;
        return {
          set: () => ({ where: () => Promise.reject(new Error('write failed')) }),
        };
      }
      return realUpdate(...args);
    };

    await click('Save name for Emma');
    await waitFor(() =>
      expect(alertSpy.mock.calls.some((c) => c[0] === 'Error')).toBe(true)
    );
    // Not optimistic, and left open with the draft intact so the retry is
    // one tap rather than a re-open and a retype.
    expect(mockDb.writes).toHaveLength(0);
    expect(nameInput().value).toBe('Emmaline');
    // The latch was released in `finally`, so the retry goes through.
    await click('Save name for Emma');
    await waitFor(() => expect(mockDb.writes).toHaveLength(1));
    expect((mockDb.writes[0] as { values: unknown }).values).toEqual({ name: 'Emmaline' });
  });
});

/**
 * v0.5.178 — `children.dateOfBirth` and `notes` have been captured since
 * v0.1.0 and read back by no surface in the app (NEXT_STEPS gap #-1.5, the
 * same write-only defect v0.5.161 closed for a food's default preparation).
 * The Family card is the first place a parent sees what they typed.
 */
describe('SettingsScreen — child date of birth and notes (v0.5.178)', () => {
  let alertSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useChildStore.getState().selectChild(EMMA.id);
  });

  afterEach(() => {
    alertSpy.mockRestore();
    errorSpy.mockRestore();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  /**
   * Derived from the wall clock rather than a literal, so the assertion does
   * not silently start describing a different age as the year turns over —
   * the trap NEXT_STEPS gap #-1(c) records for the date fixtures.
   */
  function isoMonthsAgo(months: number) {
    // Pin to the 1st: on the 31st, setMonth into a 30-day month rolls forward a day
    // (Oct 31 - 28 months = "Jun 31" = Jul 1), making the child a month younger.
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() - months);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  it('shows a toddler age in whole months beside the name', async () => {
    await renderWithChildren([{ ...EMMA, dateOfBirth: isoMonthsAgo(9) }]);
    expect(screen.getByLabelText('Rename Emma')).toBeTruthy();
    expect(screen.getByText('9 months')).toBeTruthy();
  });

  it('shows years and months once the child is over two', async () => {
    await renderWithChildren([{ ...EMMA, dateOfBirth: isoMonthsAgo(28) }]);
    expect(screen.getByText('2y 4m')).toBeTruthy();
  });

  it('shows the notes a parent recorded on the add screen', async () => {
    await renderWithChildren([{ ...EMMA, notes: 'Gags on purees' }]);
    expect(screen.getByText('Gags on purees')).toBeTruthy();
  });

  it('renders each child against its own row rather than the first one', async () => {
    await renderWithChildren([
      { ...EMMA, dateOfBirth: isoMonthsAgo(9), notes: 'Gags on purees' },
      { ...NOAH, dateOfBirth: isoMonthsAgo(28), notes: 'Loves crunchy food' },
    ]);
    expect(screen.getByText('9 months')).toBeTruthy();
    expect(screen.getByText('2y 4m')).toBeTruthy();
    expect(screen.getByText('Gags on purees')).toBeTruthy();
    expect(screen.getByText('Loves crunchy food')).toBeTruthy();
  });

  it('collapses both lines when neither was recorded', async () => {
    // The common case — both fields are optional on the add path — so the row
    // must not grow an empty line or a placeholder.
    await renderWithChildren([EMMA]);
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();
    expect(screen.queryByText('Newborn')).toBeNull();
    expect(screen.queryByText('0 months')).toBeNull();
  });

  it('shows nothing rather than a negative age for a malformed or future date', async () => {
    // The column has no format constraint, so a legacy or synced row can hold
    // one even though `childSchema` rejects it on the add path.
    await renderWithChildren([
      { ...EMMA, dateOfBirth: '12/05/2020' },
      { ...NOAH, dateOfBirth: '2099-01-01' },
    ]);
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();
    expect(screen.getByLabelText('Delete Noah')).toBeTruthy();
    expect(screen.queryByText('12/05/2020')).toBeNull();
    expect(screen.queryByText(/^-/)).toBeNull();
  });

  it("opens that child's detail screen from its own row", async () => {
    // The detail screen is the only place DOB and notes can be corrected, so
    // each row must route to *its* child, not the first one in the list.
    await renderWithChildren([EMMA, NOAH]);
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Edit Noah's details"));
    });
    expect(mockRouter.push).toHaveBeenCalledWith('/child/child-2');
  });
});

// Settings is where a parent switches to dark mode, so it is the screen they
// look at the moment the theme changes. One child with notes renders every row
// style; opening Rename adds the edit row.
describe('SettingsScreen — theme', () => {
  beforeEach(() => {
    mockDb = createMockDb();
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useSettingsStore.setState({ theme: 'light', feedingProfile: 'typical' });
  });

  afterEach(() => {
    setMockTheme('light');
    useSettingsStore.setState({ theme: 'system', feedingProfile: 'typical' });
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  it.each(THEMES)('paints the cards, rows and chips with the %s tokens', async (name, theme) => {
    setMockTheme(name);
    await renderWithChildren([{ ...EMMA, notes: 'Prefers crunchy' }]);

    // The first ancestor of the title that paints a background is the screen.
    let container = screen.getByText('Settings').parentElement!;
    const unpainted = ['', 'rgba(0, 0, 0, 0)'];
    while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
      container = container.parentElement!;
    }
    const el = (text: string | RegExp) => screen.getByText(text);
    const color = (text: string | RegExp) => getComputedStyle(el(text)).color;
    const fill = (node: Element) => getComputedStyle(node).backgroundColor;
    const nameRow = el('Name').parentElement!;
    // Light is selected (settings store), Dark is not.
    const selectedChip = screen.getByLabelText('Theme: Light');
    const chip = screen.getByLabelText('Theme: Dark');
    const c = theme.colors;
    expect({
      background: fill(container),
      title: color('Settings'),
      sectionTitle: color('Profile'),
      card: fill(nameRow.parentElement!),
      divider: fill(nameRow.nextElementSibling!),
      label: color('Name'),
      value: color('Anne'),
      childMeta: color('Prefers crunchy'),
      rename: color('Rename'),
      delete: color('Delete'),
      arrow: color('>'),
      chip: { background: fill(chip), text: color('Dark') },
      selectedChip: { background: fill(selectedChip), text: color('Light') },
      profileDescription: color('8–15 exposures to acceptance'),
      signOut: color('Sign Out'),
      signOutButton: fill(el('Sign Out').parentElement!),
      tagline: color('So Your Tongue Can Learn'),
    }).toEqual({
      background: rgb(c.background),
      title: rgb(c.text),
      sectionTitle: rgb(c.textSecondary),
      card: rgb(c.cardBackground),
      divider: rgb(c.borderLight),
      label: rgb(c.text),
      value: rgb(c.textSecondary),
      childMeta: rgb(c.textTertiary),
      rename: rgb(c.primaryStrong),
      delete: rgb(c.error),
      arrow: rgb(c.textTertiary),
      chip: { background: rgb(c.surface), text: rgb(c.textSecondary) },
      selectedChip: { background: rgb(c.primaryLight), text: rgb(c.primaryStrong) },
      profileDescription: rgb(c.textSecondary),
      signOut: rgb(c.error),
      signOutButton: rgba(c.error, '15'),
      tagline: rgb(c.textTertiary),
    });

    await click('Rename Emma');
    const input = getComputedStyle(screen.getByLabelText("Child's name"));
    expect({
      inputBorder: input.borderTopColor,
      inputText: input.color,
      save: color('Save'),
      cancel: color('Cancel'),
    }).toEqual({
      inputBorder: rgb(c.border),
      inputText: rgb(c.text),
      save: rgb(c.primaryStrong),
      cancel: rgb(c.textSecondary),
    });
  });
});

/**
 * A failed children read (NEXT_STEPS C15, the v0.5.281–v0.5.285 rule). An
 * empty Family card reads as "no children yet" and invites re-adding a child
 * the family already has; after a family switch it would show the previous
 * family's children.
 */
describe('SettingsScreen — Family load failure', () => {
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    useAuthStore.getState().logout();
    useChildStore.getState().clear();
  });

  async function renderFailing() {
    mockDb.failReads();
    await act(async () => {
      render(
        <SafeArea>
          <SettingsScreen />
        </SafeArea>
      );
    });
    await waitFor(() => expect(screen.getByText('Settings')).toBeTruthy());
  }

  it('says the children could not be loaded when the first read fails', async () => {
    await renderFailing();

    await waitFor(() => expect(screen.getByText('Your children could not be loaded.')).toBeTruthy());
    expect(errorSpy).toHaveBeenCalled();
  });

  it('retries the read from the failed state', async () => {
    await renderFailing();
    await waitFor(() => expect(screen.getByText('Your children could not be loaded.')).toBeTruthy());

    // The client mock reads through a getter, so a fresh db is a recovered one.
    mockDb = createMockDb();
    mockDb.queueSelect([EMMA]);
    await click('Try loading children again');

    await waitFor(() => expect(screen.getByLabelText('Delete Emma')).toBeTruthy());
    expect(screen.queryByText('Your children could not be loaded.')).toBeNull();
  });

  it('keeps the children when a refresh for the same family fails', async () => {
    await renderWithChildren([EMMA]);
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();

    // Returning to the tab re-runs the focus callback; this read fails.
    mockDb.failReads();
    await act(async () => {
      mockFocus.callback?.();
    });

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();
    expect(screen.queryByText('Your children could not be loaded.')).toBeNull();
  });

  it("does not show the previous family's children when the new family's read fails", async () => {
    await renderWithChildren([EMMA]);
    expect(screen.getByLabelText('Delete Emma')).toBeTruthy();

    mockDb.failReads();
    act(() => useAuthStore.getState().setFamilyId('fam-2'));

    await waitFor(() => expect(screen.getByText('Your children could not be loaded.')).toBeTruthy());
    expect(screen.queryByLabelText('Delete Emma')).toBeNull();
  });
});
