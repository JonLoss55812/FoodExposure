/**
 * Screen tests for `app/child/[id].tsx` — the edit half of NEXT_STEPS gap
 * #-1.5. A child's date of birth and notes were captured on Add Child and,
 * since v0.5.178, displayed on the Settings row, but nothing could change
 * them: a typo was permanent short of Delete Child, which cascades away every
 * exposure the child has logged.
 *
 * What has to be true here: the form is seeded from the stored row; Save is an
 * `update` scoped to *this* child's id (not an insert, which would fork the
 * child in two); clearing an optional field persists `null`, not `''`; editing
 * does not switch the app's selected child the way adding one does; and a
 * failed write is retryable.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { Alert } from 'react-native';
import { eq } from 'drizzle-orm';
import * as schema from '@/src/db/schema';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import { rgb, setMockTheme } from '@/src/test-utils/mock-theme';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { formatChildAge } from '@/src/lib/utils';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
let mockParams: { id?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

let mockDb: MockDb;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockDb.db;
  },
}));

import ChildDetailScreen from '../[id]';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';

const NOAH = {
  id: 'child-2',
  name: 'Noah',
  dateOfBirth: '2024-03-15',
  avatarEmoji: '👦',
  notes: 'Gags on mixed textures',
};

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function valueOf(label: string) {
  return (screen.getByLabelText(label) as HTMLInputElement).value;
}

async function renderWith(rows: unknown[]) {
  mockDb.queueSelect(rows);
  await act(async () => {
    render(<ChildDetailScreen />);
  });
}

async function tapSave() {
  await act(async () => {
    fireEvent.click(screen.getByLabelText('Save Changes'));
  });
}

function updates() {
  return mockDb.writes.filter((w) => w.kind === 'update') as {
    kind: 'update';
    values: Record<string, unknown>;
    where: unknown;
  }[];
}

describe('ChildDetailScreen', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    mockParams = { id: NOAH.id };
    jest.clearAllMocks();
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    useAuthStore.getState().logout();
    useAuthStore.getState().login({
      userId: 'user-1',
      familyId: 'fam-1',
      email: 'anne@tonguetutor.app',
      displayName: 'Anne',
    });
    useChildStore.getState().selectChild('child-1');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('gives the header Cancel link a 44pt tap target', async () => {
    // The header link is text-only; the min-height makes its tap target 44pt
    // rather than the ~20px line of text (react-native-web ignores hitSlop).
    await renderWith([NOAH]);
    expect(getComputedStyle(screen.getByLabelText('Cancel')).minHeight).toBe('44px');
  });

  it('seeds every field from the stored row', async () => {
    await renderWith([NOAH]);
    expect(valueOf("Child's name")).toBe('Noah');
    expect(valueOf('Date of birth (optional)')).toBe('2024-03-15');
    expect(valueOf('Notes (optional)')).toBe('Gags on mixed textures');
  });

  it('updates this child by id, and never inserts a second row', async () => {
    await renderWith([NOAH]);
    type('Date of birth (optional)', '2024-03-05');
    type('Notes (optional)', '  Now tolerates purees  ');
    await tapSave();

    await waitFor(() => expect(mockRouter.back).toHaveBeenCalled());
    expect(mockDb.writes.map((w) => w.kind)).toEqual(['update']);
    const [write] = updates();
    expect(write.values).toEqual({
      name: 'Noah',
      dateOfBirth: '2024-03-05',
      avatarEmoji: '👦',
      notes: 'Now tolerates purees',
    });
    expect(write.where).toEqual(eq(schema.children.id, NOAH.id));
  });

  it('persists a cleared date of birth and notes as null, not an empty string', async () => {
    await renderWith([NOAH]);
    type('Date of birth (optional)', '');
    type('Notes (optional)', '   ');
    await tapSave();

    await waitFor(() => expect(updates()).toHaveLength(1));
    expect(updates()[0].values).toMatchObject({ dateOfBirth: null, notes: null });
  });

  it('seeds an absent date and notes as empty and keeps them null on save', async () => {
    await renderWith([{ ...NOAH, dateOfBirth: null, notes: null }]);
    expect(valueOf('Date of birth (optional)')).toBe('');
    type("Child's name", 'Noah B');
    await tapSave();

    await waitFor(() => expect(updates()).toHaveLength(1));
    expect(updates()[0].values).toMatchObject({ name: 'Noah B', dateOfBirth: null, notes: null });
  });

  it('does not switch the selected child the way adding one does', async () => {
    await renderWith([NOAH]);
    await tapSave();
    await waitFor(() => expect(updates()).toHaveLength(1));
    expect(useChildStore.getState().selectedChildId).toBe('child-1');
  });

  it('rejects a future date of birth through the schema and writes nothing', async () => {
    await renderWith([NOAH]);
    type('Date of birth (optional)', '2099-01-01');
    await tapSave();

    expect(await screen.findByText('Date of birth cannot be in the future')).toBeTruthy();
    expect(mockDb.writes).toHaveLength(0);
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  // v0.5.291–v0.5.292 keep an exposure from being dated before the birth; this
  // is the other side of that bound. A DOB moved past logged exposures would
  // export those rows with a blank `age_months`.
  describe('date of birth after the first logged exposure', () => {
    const firstExposure = { occurredAt: new Date(2024, 2, 10, 12) }; // 2024-03-10, local

    it('refuses a date of birth later than the first exposure, and writes nothing', async () => {
      await renderWith([NOAH]);
      mockDb.queueSelect([firstExposure]);
      type('Date of birth (optional)', '2024-03-11');
      await tapSave();

      expect(
        await screen.findByText('Noah has an exposure logged on 2024-03-10, before this date.'),
      ).toBeTruthy();
      expect(mockDb.writes).toHaveLength(0);
      expect(mockRouter.back).not.toHaveBeenCalled();
    });

    it('accepts a date of birth on the same day as the first exposure', async () => {
      await renderWith([NOAH]);
      mockDb.queueSelect([firstExposure]);
      type('Date of birth (optional)', '2024-03-10');
      await tapSave();

      await waitFor(() => expect(updates()).toHaveLength(1));
      expect(updates()[0].values).toMatchObject({ dateOfBirth: '2024-03-10' });
    });

    it('does not block other edits when the stored date of birth is unchanged', async () => {
      // Rows saved before the bound existed may already predate the birth. A
      // parent fixing a name must not be stopped by data they did not touch.
      await renderWith([NOAH]);
      mockDb.queueSelect([{ occurredAt: new Date(2024, 0, 1, 12) }]);
      type("Child's name", 'Noah B');
      await tapSave();

      await waitFor(() => expect(updates()).toHaveLength(1));
      expect(updates()[0].values).toMatchObject({ name: 'Noah B', dateOfBirth: '2024-03-15' });
    });
  });

  it('shows a not-found state for an id outside this family', async () => {
    await renderWith([]);
    expect(screen.getByText('Child Not Found')).toBeTruthy();
    expect(screen.queryByLabelText('Save Changes')).toBeNull();
  });

  it('alerts on a failed load rather than pretending the child is missing silently', async () => {
    mockDb.failReads();
    await act(async () => {
      render(<ChildDetailScreen />);
    });
    expect(alertSpy).toHaveBeenCalledWith('Error', expect.stringContaining('Failed to load child'));
  });

  // A failed read is not a missing child: "may have been removed" would send a
  // parent to Settings to look for a child who is still there (v0.5.285's
  // food-detail rule).
  it('says the load failed, not "Child Not Found", when the read fails', async () => {
    mockDb.failReads();
    await act(async () => {
      render(<ChildDetailScreen />);
    });
    expect(screen.getByText("Couldn't Load Child")).toBeTruthy();
    expect(screen.queryByText('Child Not Found')).toBeNull();
    expect(screen.queryByLabelText('Save Changes')).toBeNull();
  });

  it('retries the read from the failed state', async () => {
    mockDb.failReads();
    await act(async () => {
      render(<ChildDetailScreen />);
    });

    // The client mock reads through a getter, so a fresh db is a recovered one.
    mockDb = createMockDb();
    mockDb.queueSelect([NOAH]);
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Try Again'));
    });

    await waitFor(() => expect(valueOf("Child's name")).toBe('Noah'));
    expect(screen.queryByText("Couldn't Load Child")).toBeNull();
  });

  it('alerts on a failed save, stays on the screen, and stays retryable', async () => {
    await renderWith([NOAH]);
    mockDb.failNextWrite();
    type('Notes (optional)', 'Licked a carrot');
    await tapSave();

    await waitFor(() =>
      expect(alertSpy).toHaveBeenCalledWith('Error', expect.stringContaining('Failed to save child')),
    );
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(valueOf('Notes (optional)')).toBe('Licked a carrot');

    await tapSave();
    await waitFor(() => expect(updates()).toHaveLength(1));
    expect(updates()[0].values).toMatchObject({ notes: 'Licked a carrot' });
  });

  // ChildForm has its own theme test (v0.5.246); this pins only the screen
  // chrome around it, in the loaded state and in the not-found state.
  describe('theme', () => {
    afterEach(() => setMockTheme('light'));

    const THEMES = [
      ['light', lightTheme],
      ['dark', darkTheme],
    ] as const;

    /** The first ancestor of `el` that paints a background is the screen. */
    function screenBackground(el: HTMLElement) {
      let container = el.parentElement!;
      const unpainted = ['', 'rgba(0, 0, 0, 0)'];
      while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
        container = container.parentElement!;
      }
      return getComputedStyle(container).backgroundColor;
    }

    it.each(THEMES)('paints the loaded screen chrome with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      await renderWith([NOAH]);

      const title = screen.getByText(`${NOAH.avatarEmoji} ${NOAH.name}`);
      const c = theme.colors;
      expect({
        background: screenBackground(title),
        cancel: getComputedStyle(screen.getByText('Cancel')).color,
        title: getComputedStyle(title).color,
        age: getComputedStyle(screen.getByText(formatChildAge(NOAH.dateOfBirth)!)).color,
      }).toEqual({
        background: rgb(c.background),
        cancel: rgb(c.primaryStrong),
        title: rgb(c.text),
        age: rgb(c.textSecondary),
      });
    });

    it.each(THEMES)('paints the not-found screen with the %s background', async (name, theme) => {
      setMockTheme(name);
      await renderWith([]);

      expect(screenBackground(screen.getByText('Child Not Found'))).toBe(rgb(theme.colors.background));
    });
  });
});
