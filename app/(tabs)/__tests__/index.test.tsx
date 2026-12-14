/**
 * Screen tests for `app/(tabs)/index.tsx` — the dashboard, and the first
 * screen a parent sees on every launch.
 *
 * The load-bearing untested logic is the *summary* wiring. Three numbers are
 * derived here and nowhere else, from three different reads:
 *
 *  - **Foods Tracked** (v0.5.85) is `new Set(allExposures.map(e => e.foodId)).size`,
 *    deliberately *not* the sum of the stage-distribution buckets. The buckets
 *    come from `computeStageCounts`, which skips exposures whose stage is not
 *    in `STAGE_ORDER` — correct for the distribution grid (an unknown stage has
 *    no column to render in) and wrong for a "how many foods have we tried"
 *    count, because a food with only unknown-stage rows is still a tried food.
 *    The two numbers only diverge when such a row exists, so a test that does
 *    not create one cannot tell the fixed code from the bug.
 *  - **Today's Exposures** comes from its own date-scoped query, not from the
 *    recent-activity list, so it must be read off the second query's result.
 *  - the **stage distribution** buckets each food at its *highest* reached
 *    stage — one food with three exposures is one entry, not three.
 *
 * Harness: the v0.5.146 seams plus the v0.5.148 tab-screen additions
 * (`useFocusEffect` mocked to a plain `useEffect`, `SafeArea` wrapper), from
 * `src/test-utils/screen-helpers` (v0.5.151).
 */
import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import { Alert } from 'react-native';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import { SafeArea, click } from '@/src/test-utils/screen-helpers';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  // The latest callback is kept so a test can stand in for a second focus.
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

import DashboardScreen from '../index';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { rgb, setMockTheme } from '@/src/test-utils/mock-theme';

const THEMES = [
  ['light', lightTheme],
  ['dark', darkTheme],
] as const;

const CHILD_ID = 'child-1';
const EMMA = { id: CHILD_ID, familyId: 'fam-1', name: 'Emma', avatarEmoji: '👧' };

/**
 * Queue the four reads `loadData` issues, in the order the screen makes them:
 * children, today's exposures, recent exposures (joined), all exposures.
 */
function queueLoad(opts: {
  children?: unknown[];
  today?: unknown[];
  recent?: unknown[];
  all?: unknown[];
}) {
  mockDb.queueSelect(opts.children ?? [EMMA]);
  mockDb.queueSelect(opts.today ?? []);
  mockDb.queueSelect(opts.recent ?? []);
  mockDb.queueSelect(opts.all ?? []);
}

function renderScreen() {
  return render(
    <SafeArea>
      <DashboardScreen />
    </SafeArea>,
  );
}

function exposure(over: Record<string, unknown>) {
  return { id: 'e-x', foodId: 'food-1', stage: 'tolerate', ...over };
}

describe('DashboardScreen', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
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
    useAuthStore.getState().setOnboarded(true);
    useChildStore.getState().selectChild(CHILD_ID);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders the child selector and the summary row once loaded', async () => {
    queueLoad({});
    renderScreen();

    await waitFor(() => expect(screen.getByLabelText('Select Emma')).toBeTruthy());
    expect(screen.getByLabelText("Today's Exposures: 0")).toBeTruthy();
    expect(screen.getByLabelText('Foods Tracked: 0')).toBeTruthy();
    expect(screen.getByLabelText('Log new food exposure')).toBeTruthy();
  });

  it("reads Today's Exposures from the date-scoped query, not the recent list", async () => {
    queueLoad({
      // Three rows today; the recent list is deliberately longer, so a screen
      // that counted `recent` instead would report 4.
      today: [exposure({ id: 'e1' }), exposure({ id: 'e2' }), exposure({ id: 'e3' })],
      recent: [
        { id: 'e1', foodId: 'food-1', foodName: 'Apple', childName: 'Emma', stage: 'taste', rating: null, notes: null, occurredAt: new Date() },
        { id: 'e0', foodId: 'food-1', foodName: 'Apple', childName: 'Emma', stage: 'smell', rating: null, notes: null, occurredAt: new Date() },
      ],
      all: [exposure({ id: 'e1' })],
    });
    renderScreen();

    await waitFor(() => expect(screen.getByLabelText("Today's Exposures: 3")).toBeTruthy());
  });

  it('counts Foods Tracked as distinct foods, not exposures', async () => {
    queueLoad({
      all: [
        exposure({ id: 'e1', foodId: 'food-1', stage: 'tolerate' }),
        exposure({ id: 'e2', foodId: 'food-1', stage: 'smell' }),
        exposure({ id: 'e3', foodId: 'food-2', stage: 'taste' }),
      ],
    });
    renderScreen();

    await waitFor(() => expect(screen.getByLabelText('Foods Tracked: 2')).toBeTruthy());
  });

  it('counts a food whose only exposures carry an unknown stage (v0.5.85)', async () => {
    // The load-bearing case: `computeStageCounts` skips food-2 entirely
    // (its stage is not in STAGE_ORDER), so the pre-v0.5.85 sum-of-buckets
    // count reported 1. A tried food is tried even if its stage is
    // unclassifiable, so the correct answer is 2.
    queueLoad({
      all: [
        exposure({ id: 'e1', foodId: 'food-1', stage: 'taste' }),
        exposure({ id: 'e2', foodId: 'food-2', stage: 'mystery' }),
      ],
    });
    renderScreen();

    await waitFor(() => expect(screen.getByLabelText('Foods Tracked: 2')).toBeTruthy());
    // ...while the distribution grid still shows only the classifiable one.
    expect(screen.getByLabelText('Taste stage: 1 food')).toBeTruthy();
    expect(screen.getByLabelText('Tolerate stage: 0 foods')).toBeTruthy();
  });

  it('buckets each food at its highest reached stage', async () => {
    queueLoad({
      all: [
        // One food, three exposures — one entry in the grid, at `taste`.
        exposure({ id: 'e1', foodId: 'food-1', stage: 'tolerate' }),
        exposure({ id: 'e2', foodId: 'food-1', stage: 'taste' }),
        exposure({ id: 'e3', foodId: 'food-1', stage: 'smell' }),
        exposure({ id: 'e4', foodId: 'food-2', stage: 'tolerate' }),
      ],
    });
    renderScreen();

    await waitFor(() => expect(screen.getByText('Stage Distribution')).toBeTruthy());
    expect(screen.getByLabelText('Taste stage: 1 food')).toBeTruthy();
    expect(screen.getByLabelText('Tolerate stage: 1 food')).toBeTruthy();
    expect(screen.getByLabelText('Smell stage: 0 foods')).toBeTruthy();
  });

  it('hides the Stage Distribution section when nothing is bucketed', async () => {
    queueLoad({ all: [] });
    renderScreen();

    await waitFor(() => expect(screen.getByLabelText('Foods Tracked: 0')).toBeTruthy());
    expect(screen.queryByText('Stage Distribution')).toBeNull();
  });

  it('renders recent exposures and routes to the food on tap', async () => {
    queueLoad({
      recent: [
        {
          id: 'e1',
          foodId: 'food-7',
          foodName: 'Broccoli',
          childName: 'Emma',
          stage: 'smell',
          rating: null,
          notes: null,
          occurredAt: new Date(),
        },
      ],
    });
    renderScreen();

    await waitFor(() => expect(screen.getByText('Broccoli')).toBeTruthy());
    await click('Open Broccoli details');
    expect(mockRouter.push).toHaveBeenCalledWith('/food/food-7');
  });

  it('shows the no-exposures copy when the child has logged nothing', async () => {
    queueLoad({});
    renderScreen();

    await waitFor(() => expect(screen.getByText('Recent Activity')).toBeTruthy());
    expect(
      screen.getByText('No exposures logged yet. Start by logging your first food exposure!'),
    ).toBeTruthy();
  });

  it('shows the add-child empty state and issues no exposure queries', async () => {
    // An empty family: `ensureSelection([])` leaves the selection null, so the
    // screen must bail before the three child-scoped reads. A second read
    // would drain to [] and pass silently, so assert the read count.
    //
    // The selection starts null here on purpose. With a child selected,
    // `ensureSelection([])` clears it, which changes `loadData`'s dependency
    // and re-runs the focus effect — a second *children* read, still no
    // child-scoped one. Starting null keeps the read count unambiguous, so a
    // regression that reached the exposures query is the only way to move it.
    useChildStore.getState().clear();
    mockDb.queueSelect([]);
    renderScreen();

    await waitFor(() => expect(screen.getByText('Add Your First Child')).toBeTruthy());
    expect(mockDb.selectCount()).toBe(1);
    expect(screen.queryByLabelText('Foods Tracked: 0')).toBeNull();

    await click('Add Child');
    expect(mockRouter.push).toHaveBeenCalledWith('/child/add');
  });

  it('alerts and renders no summary when the load fails', async () => {
    mockDb.failReads(new Error('db down'));
    renderScreen();

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Error');
    expect(screen.queryByLabelText('Foods Tracked: 0')).toBeNull();
  });

  // A failed children read leaves the list empty, which is also what a family
  // with no children looks like. Offering "Add Child" there invites a parent
  // to re-add a child who already exists.
  it('says the load failed, not "Add Your First Child", when the first load fails', async () => {
    mockDb.failReads(new Error('db down'));
    renderScreen();

    await waitFor(() => expect(screen.getByText("Couldn't Load Your Family")).toBeTruthy());
    expect(screen.queryByText('Add Your First Child')).toBeNull();
    expect(screen.queryByText('Add Child')).toBeNull();
  });

  it('retries the first load from the failed state', async () => {
    mockDb.failReads(new Error('db down'));
    renderScreen();
    await waitFor(() => expect(screen.getByText("Couldn't Load Your Family")).toBeTruthy());

    // The client mock reads through a getter, so a fresh db is a recovered one.
    mockDb = createMockDb();
    queueLoad({ all: [exposure({ id: 'e1' })] });
    await click('Try Again');

    await waitFor(() => expect(screen.getByLabelText('Foods Tracked: 1')).toBeTruthy());
    expect(screen.queryByText("Couldn't Load Your Family")).toBeNull();
  });

  // A childless family's load returns before the reads that clear the flag,
  // so a recovered retry must still reach "Add Your First Child".
  it('shows "Add Your First Child" when a retry succeeds for a family with no children', async () => {
    mockDb.failReads(new Error('db down'));
    renderScreen();
    await waitFor(() => expect(screen.getByText("Couldn't Load Your Family")).toBeTruthy());

    mockDb = createMockDb();
    mockDb.queueSelect([]);
    await click('Try Again');

    await waitFor(() => expect(screen.getByText('Add Your First Child')).toBeTruthy());
  });

  // The chip says Leo, so Emma's numbers and her named activity cards must not
  // stay under it when Leo's load fails: the parent would read them as Leo's.
  it("does not leave the previous child's numbers under a newly selected child whose load fails", async () => {
    const LEO = { id: 'child-2', familyId: 'fam-1', name: 'Leo', avatarEmoji: '👦' };
    queueLoad({
      children: [EMMA, LEO],
      today: [exposure({ id: 'e1' }), exposure({ id: 'e2' })],
      recent: [
        { id: 'e1', foodId: 'food-1', foodName: 'Apple', childName: 'Emma', stage: 'taste', rating: null, notes: null, occurredAt: new Date() },
      ],
      all: [exposure({ id: 'e1' })],
    });
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText("Today's Exposures: 2")).toBeTruthy());

    mockDb.failReads(new Error('db down'));
    await click('Select Leo');

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(screen.queryByLabelText("Today's Exposures: 2")).toBeNull();
    expect(screen.queryByLabelText('Foods Tracked: 1')).toBeNull();
    expect(screen.queryByText('Apple')).toBeNull();
    expect(screen.getByText(/Couldn't load this child's activity/)).toBeTruthy();
  });

  // The chips are the family's children, so a failed load after a family
  // change must not leave the previous family's children selectable under the
  // new family (NEXT_STEPS C15).
  it("does not show the previous family's children when the new family's load fails", async () => {
    queueLoad({});
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText('Select Emma')).toBeTruthy());

    mockDb.failReads(new Error('db down'));
    act(() => {
      useAuthStore.getState().login({
        userId: 'user-2',
        familyId: 'fam-2',
        email: 'bo@tonguetutor.app',
        displayName: 'Bo',
      });
    });

    await waitFor(() => expect(screen.getByText("Couldn't Load Your Family")).toBeTruthy());
    expect(screen.queryByLabelText('Select Emma')).toBeNull();
  });

  // A failed refresh for the same child keeps that child's (still correct)
  // numbers rather than replacing them with an error card (NEXT_STEPS C14).
  it("keeps the child's numbers when a refresh for the same child fails", async () => {
    queueLoad({ today: [exposure({ id: 'e1' }), exposure({ id: 'e2' })] });
    renderScreen();
    await waitFor(() => expect(screen.getByLabelText("Today's Exposures: 2")).toBeTruthy());

    // Returning to the tab re-runs the focus callback; this load fails.
    mockDb.failReads(new Error('db down'));
    await act(async () => {
      mockFocus.callback?.();
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(screen.getByLabelText("Today's Exposures: 2")).toBeTruthy();
    expect(screen.queryByText(/Couldn't load this child's activity/)).toBeNull();
  });

  // The same rule for a family with no children (v0.5.308): the empty list on
  // screen was loaded for this family, so a failed refresh keeps "Add Your
  // First Child" rather than claiming the family could not be read.
  it('keeps "Add Your First Child" when a refresh for a childless family fails', async () => {
    useChildStore.getState().clear();
    mockDb.queueSelect([]);
    renderScreen();
    await waitFor(() => expect(screen.getByText('Add Your First Child')).toBeTruthy());

    mockDb.failReads(new Error('db down'));
    await act(async () => {
      mockFocus.callback?.();
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(screen.getByText('Add Your First Child')).toBeTruthy();
    expect(screen.queryByText("Couldn't Load Your Family")).toBeNull();
  });

  it('redirects to onboarding and renders nothing when not onboarded', async () => {
    useAuthStore.getState().setOnboarded(false);
    renderScreen();

    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith('/onboarding'));
    expect(screen.queryByText('TongueTutor')).toBeNull();
    // The focus effect must early-return too — a query behind the redirect
    // would race the unmount.
    expect(mockDb.selectCount()).toBe(0);
  });

  // The first screen on every launch, so a light card left in dark mode is the
  // first thing a parent would see. One tracked food with no recent rows
  // renders the summary cards, the stage grid and the empty-activity card.
  describe('theme', () => {
    afterEach(() => setMockTheme('light'));

    it.each(THEMES)('paints the summary, stages and empty card with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      queueLoad({ all: [exposure({ id: 'e1', foodId: 'food-1', stage: 'tolerate' })] });
      renderScreen();
      await waitFor(() => expect(screen.getByLabelText('Foods Tracked: 1')).toBeTruthy());

      // The first ancestor of the title that paints a background is the screen.
      let container = screen.getByText('TongueTutor').parentElement!;
      const unpainted = ['', 'rgba(0, 0, 0, 0)'];
      while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
        container = container.parentElement!;
      }
      const color = (node: Element) => getComputedStyle(node).color;
      const fill = (node: Element) => getComputedStyle(node).backgroundColor;
      const summary = screen.getByLabelText('Foods Tracked: 1');
      const logCard = screen.getByLabelText('Log new food exposure');
      const stage = screen.getByLabelText('Tolerate stage: 1 food');
      const emptyText = screen.getByText(/^No exposures logged yet/);
      const c = theme.colors;
      expect({
        background: fill(container),
        tagline: color(screen.getByText('So Your Tongue Can Learn')),
        title: color(screen.getByText('TongueTutor')),
        summaryCard: fill(summary),
        summaryNumber: color(summary.children[0]),
        summaryLabel: color(summary.children[1]),
        logCard: fill(logCard),
        addIcon: color(screen.getByText('+')),
        sectionTitle: color(screen.getByText('Stage Distribution')),
        stageCount: color(stage.children[1]),
        stageLabel: color(stage.children[2]),
        emptyCard: fill(emptyText.parentElement!),
        emptyText: color(emptyText),
      }).toEqual({
        background: rgb(c.background),
        tagline: rgb(c.primaryStrong),
        title: rgb(c.text),
        summaryCard: rgb(c.cardBackground),
        summaryNumber: rgb(c.primaryStrong),
        summaryLabel: rgb(c.textSecondary),
        logCard: rgb(c.cardBackground),
        addIcon: rgb(c.primaryStrong),
        sectionTitle: rgb(c.text),
        stageCount: rgb(c.text),
        stageLabel: rgb(c.textSecondary),
        emptyCard: rgb(c.surface),
        emptyText: rgb(c.textSecondary),
      });
    });
  });
});
