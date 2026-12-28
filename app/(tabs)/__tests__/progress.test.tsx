/**
 * Screen tests for `app/(tabs)/progress.tsx` — the therapist-facing view, and
 * the last of NEXT_STEPS gap #1's named tab targets.
 *
 * `calcProgressStats` is already unit-tested in isolation; what was untested is
 * how the screen *presents* it, and two of those presentation choices are
 * clinically load-bearing:
 *
 *  - **The threshold shown must follow the feeding profile.** It is 15/20/30
 *    for typical/picky/ARFID, it appears in two places (the section header tag
 *    and every per-food row), and those two must agree — a parent reading
 *    "3/20" under a header that says 15 has no way to know which number the
 *    app is actually counting toward. Only a non-default profile separates a
 *    correct implementation from one that hardcodes 15, so the picky test is
 *    the one that does the work here.
 *  - **The three early-return branches are distinguishable states.** "No child
 *    selected" and "no exposures yet" are different problems with different
 *    cures, and each empty state routes at its own fix; the pre-v0.5.35 screen
 *    rendered an all-zeros dashboard for the second one.
 *
 * Harness: the v0.5.146 seams plus the v0.5.148 tab-screen additions, imported
 * from `src/test-utils/screen-helpers` (v0.5.151).
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { Alert } from 'react-native';
import { createMockDb, type MockDb } from '@/src/test-utils/mock-db';
import { SafeArea, click } from '@/src/test-utils/screen-helpers';

const mockRouter = { replace: jest.fn(), back: jest.fn(), push: jest.fn() };
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (cb: () => void) => {
    const { useEffect } = jest.requireActual('react');
    mockFocus.callback = cb;
    useEffect(cb, [cb]);
  },
}));
// The latest focus callback, so a test can drive a second focus (returning
// to the tab) the way `log.test.tsx` and `settings.test.tsx` do.
const mockFocus: { callback: (() => void) | null } = { callback: null };

let mockDb: MockDb;
jest.mock('@/src/db/client', () => ({
  get db() {
    return mockDb.db;
  },
}));

import ProgressScreen from '../progress';
import { useAuthStore } from '@/src/stores/auth-store';
import { useChildStore } from '@/src/stores/child-store';
import { useSettingsStore } from '@/src/stores/settings-store';
import { darkTheme, lightTheme } from '@/src/styles/theme';
import { rgb, setMockTheme } from '@/src/test-utils/mock-theme';

const THEMES = [
  ['light', lightTheme],
  ['dark', darkTheme],
] as const;

const CHILD_ID = 'child-1';

function food(over: Record<string, unknown>) {
  return {
    id: 'food-x',
    familyId: 'fam-1',
    name: 'Food',
    category: 'other',
    isSafeFood: false,
    defaultPreparation: null,
    createdAt: new Date(),
    ...over,
  };
}

function exposure(over: Record<string, unknown>) {
  return {
    id: 'e-x',
    childId: CHILD_ID,
    foodId: 'food-1',
    stage: 'tolerate',
    rating: null,
    occurredAt: new Date(),
    ...over,
  };
}

/** Queue the two reads `loadStats` issues, in order: foods, then exposures. */
function queueLoad(foods: unknown[], exposures: unknown[] = []) {
  mockDb.queueSelect(foods);
  mockDb.queueSelect(exposures);
}

/** `n` exposures against one food, so its per-food row reads `n/threshold`. */
function exposuresFor(foodId: string, n: number, over: Record<string, unknown> = {}) {
  return Array.from({ length: n }, (_, i) => exposure({ id: `${foodId}-${i}`, foodId, ...over }));
}

/**
 * The value of a summary stat card, read through its label. A bare
 * `getByText('3')` is ambiguous — the same digit shows up in the stage rows
 * and category tiles — so scope the assertion to the card that owns the label.
 */
function statValue(label: string): string {
  const el = screen.getByText(label);
  return (el.parentElement?.textContent ?? '').replace(label, '');
}

function renderScreen() {
  return render(
    <SafeArea>
      <ProgressScreen />
    </SafeArea>,
  );
}

describe('ProgressScreen', () => {
  let alertSpy: jest.SpyInstance;

  beforeEach(() => {
    mockDb = createMockDb();
    mockFocus.callback = null;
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
    useSettingsStore.getState().setFeedingProfile('typical');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders the summary cards from the loaded stats', async () => {
    queueLoad(
      [food({ id: 'food-1', name: 'Apple' }), food({ id: 'food-2', name: 'Pear' })],
      [
        exposure({ id: 'e1', foodId: 'food-1' }),
        exposure({ id: 'e2', foodId: 'food-1' }),
        exposure({ id: 'e3', foodId: 'food-2' }),
      ],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());
    expect(statValue('Total Exposures')).toBe('3');
    expect(statValue('Foods Tried')).toBe('2');
    expect(statValue('This Week')).toBe('3');
  });

  it('names the loading spinner for screen readers until the first read lands', async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], [exposure({ id: 'e1', foodId: 'food-1' })]);
    renderScreen();

    // Before the reads resolve: a named progressbar, not a silent one.
    expect(screen.getByRole('progressbar', { name: 'Loading' })).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());
    expect(screen.queryByRole('progressbar', { name: 'Loading' })).toBeNull();
  });

  it('offers Add Child when no child is selected, and issues no queries', async () => {
    useChildStore.getState().clear();
    renderScreen();

    // ensureSelection leaves no child selected only when the family has none,
    // so "pick a child on the dashboard" sent the parent to an empty dashboard.
    await waitFor(() => expect(screen.getByText('No Children Yet')).toBeTruthy());
    expect(screen.getByText('Add a child to see their progress here.')).toBeTruthy();
    // The guard is upstream of both reads — a query here would be scoped to a
    // null childId and quietly return every child's rows.
    expect(mockDb.selectCount()).toBe(0);

    await click('Add Child');
    expect(mockRouter.push).toHaveBeenCalledWith('/child/add');
  });

  it('shows the No Progress Yet empty state rather than an all-zeros dashboard', async () => {
    // A child with foods in the library but nothing logged. Pre-v0.5.35 this
    // rendered three zero cards and six zero bars, which reads as broken.
    queueLoad([food({ id: 'food-1', name: 'Apple' })], []);
    renderScreen();

    await waitFor(() => expect(screen.getByText('No Progress Yet')).toBeTruthy());
    expect(screen.queryByText('Stage Distribution')).toBeNull();
    expect(screen.queryByText('Total Exposures')).toBeNull();

    await click('Log Exposure');
    expect(mockRouter.push).toHaveBeenCalledWith('/(tabs)/log');
  });

  it('renders a per-food row against the profile threshold', async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 3));
    renderScreen();

    await waitFor(() => expect(screen.getByText('Exposures Toward Acceptance')).toBeTruthy());
    expect(screen.getByText('3/15')).toBeTruthy();
    expect(screen.getByLabelText('Apple exposures progress')).toBeTruthy();
  });

  it('shows the picky threshold in both the header tag and the rows', async () => {
    // Non-default profile on purpose: on `typical` a hardcoded 15 is
    // indistinguishable from a correct read, so this is the case that pins the
    // profile actually reaching the screen.
    //
    // Honest limit, measured rather than assumed: this does *not* separate the
    // v0.5.43 `getThresholdForProfile(feedingProfile)` tag from the
    // `foodProgress[0].threshold ?? 15` it replaced. Reverting that line leaves
    // the suite green, because `calcProgressStats` derives every row's
    // threshold from the same profile and the section is gated on a non-empty
    // list, so the fallback is unreachable. v0.5.43 was a
    // single-source-the-helper refactor against a future per-row override, not
    // a live bug fix, and it is not screen-observable today.
    useSettingsStore.getState().setFeedingProfile('picky');
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 3));
    renderScreen();

    await waitFor(() => expect(screen.getByText('Exposures Toward Acceptance')).toBeTruthy());
    expect(screen.getByText('Picky · 20')).toBeTruthy();
    expect(screen.getByText('3/20')).toBeTruthy();
  });

  it('marks a food that has reached its threshold', async () => {
    queueLoad(
      [food({ id: 'food-1', name: 'Apple' }), food({ id: 'food-2', name: 'Pear' })],
      [...exposuresFor('food-1', 15), ...exposuresFor('food-2', 2)],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Exposures Toward Acceptance')).toBeTruthy());
    expect(screen.getByText('✓ Apple')).toBeTruthy();
    // The unreached food carries no marker — a blanket '✓ ' prefix would make
    // the reached state meaningless.
    expect(screen.getByText('Pear')).toBeTruthy();
  });

  it('discloses truncation past the top 10 foods', async () => {
    const foods = Array.from({ length: 12 }, (_, i) =>
      food({ id: `food-${i}`, name: `Food ${i}` }),
    );
    const exposures = foods.flatMap((f) => exposuresFor(f.id as string, 1));
    queueLoad(foods, exposures);
    renderScreen();

    await waitFor(() => expect(screen.getByText('Exposures Toward Acceptance')).toBeTruthy());
    expect(screen.getByText('Showing top 10 of 12')).toBeTruthy();
  });

  it('omits the truncation note when everything fits', async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 2));
    renderScreen();

    await waitFor(() => expect(screen.getByText('Exposures Toward Acceptance')).toBeTruthy());
    expect(screen.queryByText(/Showing top 10 of/)).toBeNull();
  });

  it('shows the acceptance gauge only when a rating has been recorded', async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 2));
    renderScreen();

    await waitFor(() => expect(screen.getByText('Stage Distribution')).toBeTruthy());
    // Every exposure above is unrated, so avgRating is 0 and the gauge — whose
    // whole content is a number out of 5 — must not claim an average of 0.0.
    expect(screen.queryByText('Average Acceptance')).toBeNull();

    mockDb = createMockDb();
    queueLoad(
      [food({ id: 'food-1', name: 'Apple' })],
      [exposure({ id: 'e1', rating: 4 }), exposure({ id: 'e2', rating: 2 })],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Average Acceptance')).toBeTruthy());
    expect(screen.getByText('3.0')).toBeTruthy();
    expect(screen.getByLabelText('Average acceptance rating')).toBeTruthy();
  });

  it('renders the stage distribution across all six stages', async () => {
    queueLoad(
      [food({ id: 'food-1', name: 'Apple' })],
      [exposure({ id: 'e1', stage: 'tolerate' }), exposure({ id: 'e2', stage: 'taste' })],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Stage Distribution')).toBeTruthy());
    // One food, bucketed at its highest stage only.
    expect(screen.getByLabelText('Taste stage food count')).toBeTruthy();
    expect(screen.getByLabelText('Tolerate stage food count')).toBeTruthy();
    expect(screen.getByText('Food Categories')).toBeTruthy();
  });

  it('marks the screen title and each section title as a heading', async () => {
    // Screen readers navigate by heading (VoiceOver's rotor, TalkBack's
    // heading jumps); without the role the screen is one flat run of text.
    queueLoad(
      [food({ id: 'food-1', name: 'Apple' })],
      [exposure({ id: 'e1', rating: 4 })],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Stage Distribution')).toBeTruthy());
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual([
      'Progress',
      'Average Acceptance',
      'Exposures Toward Acceptance',
      'Stage Distribution',
      'Food Categories',
    ]);
  });

  it('announces each stage row and category tile as one count-with-label phrase', async () => {
    // Read child by child, a tile is "🍎", "2", "Fruit": the count comes
    // before the thing it counts. One label per row/tile, as the dashboard's
    // stage grid has had since v0.5.52.
    queueLoad(
      [
        food({ id: 'food-1', name: 'Apple', category: 'fruit' }),
        food({ id: 'food-2', name: 'Pear', category: 'fruit' }),
        food({ id: 'food-3', name: 'Rice', category: 'grain' }),
      ],
      [exposure({ id: 'e1', foodId: 'food-1', stage: 'taste' })],
    );
    renderScreen();

    await waitFor(() => expect(screen.getByText('Food Categories')).toBeTruthy());
    expect(screen.getByLabelText('Fruit: 2 foods')).toBeTruthy();
    expect(screen.getByLabelText('Grain: 1 food')).toBeTruthy();
    expect(screen.getByLabelText('Dairy: 0 foods')).toBeTruthy();
    expect(screen.getByLabelText('Taste stage: 1 food')).toBeTruthy();
    expect(screen.getByLabelText('Tolerate stage: 0 foods')).toBeTruthy();
  });

  it('alerts and renders no stats when the load fails', async () => {
    mockDb.failReads(new Error('db down'));
    renderScreen();

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Error');
    // Stats stay at their empty default, so the screen falls through to the
    // zero-exposure empty state rather than showing stale or partial numbers.
    expect(screen.queryByText('Total Exposures')).toBeNull();
    // ...and not "No Progress Yet": nothing says this child has no exposures,
    // only that they could not be read.
    expect(screen.queryByText('No Progress Yet')).toBeNull();
    expect(screen.getByText("Couldn't Load Progress")).toBeTruthy();
  });

  // A failed reload for the *same* child keeps its stats: they are still this
  // child's. A profile change is the reload this harness can drive.
  it("keeps the shown child's stats when a reload for the same child fails", async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 3));
    renderScreen();
    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());

    mockDb.failReads(new Error('db down'));
    act(() => useSettingsStore.getState().setFeedingProfile('picky'));

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(statValue('Total Exposures')).toBe('3');
    expect(screen.queryByText("Couldn't Load Progress")).toBeNull();
  });

  it('retries the load from the failed state', async () => {
    mockDb.failReads(new Error('db down'));
    renderScreen();
    await waitFor(() => expect(screen.getByText("Couldn't Load Progress")).toBeTruthy());

    // The client mock reads through a getter, so a fresh db is a recovered one.
    mockDb = createMockDb();
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 2));
    await click('Try Again');

    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());
    expect(statValue('Total Exposures')).toBe('2');
  });

  // Progress has no pull-to-refresh: returning to the tab after logging on Log
  // is the only way new exposures reach these stats.
  it('reloads the stats when the tab is focused again', async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 2));
    renderScreen();
    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());
    expect(statValue('Total Exposures')).toBe('2');

    queueLoad(
      [food({ id: 'food-1', name: 'Apple' }), food({ id: 'food-2', name: 'Pear' })],
      [...exposuresFor('food-1', 2), exposure({ id: 'pear-1', foodId: 'food-2' })],
    );
    await act(async () => {
      mockFocus.callback?.();
    });

    await waitFor(() => expect(statValue('Total Exposures')).toBe('3'));
    expect(statValue('Foods Tried')).toBe('2');
  });

  it('keeps the stats when a refocus reload fails', async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 3));
    renderScreen();
    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());

    mockDb.failReads(new Error('db down'));
    await act(async () => {
      mockFocus.callback?.();
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(statValue('Total Exposures')).toBe('3');
    expect(screen.queryByText("Couldn't Load Progress")).toBeNull();
  });

  // Progress never names the child, so stale stats would pass silently as the
  // newly selected child's.
  it("does not show the previous child's stats when the newly selected child's load fails", async () => {
    queueLoad([food({ id: 'food-1', name: 'Apple' })], exposuresFor('food-1', 3));
    renderScreen();
    await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());
    expect(statValue('Total Exposures')).toBe('3');

    mockDb.failReads(new Error('db down'));
    act(() => useChildStore.getState().selectChild('child-2'));

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(screen.queryByText('Total Exposures')).toBeNull();
    expect(screen.queryByText('Apple')).toBeNull();
    expect(screen.getByText("Couldn't Load Progress")).toBeTruthy();
  });

  // The view a parent may hand to a therapist, and the tab with the most
  // card surfaces. One rated food is enough to render every section: the
  // stat cards, the rating card, a per-food row, the stage and category lists
  // and the encouragement box.
  describe('theme', () => {
    afterEach(() => setMockTheme('light'));

    it.each(THEMES)('paints the charts and cards with the %s tokens', async (name, theme) => {
      setMockTheme(name);
      queueLoad(
        [food({ id: 'food-1', name: 'Apple', category: 'fruit' })],
        exposuresFor('food-1', 3, { rating: 4 }),
      );
      renderScreen();
      await waitFor(() => expect(screen.getByText('Total Exposures')).toBeTruthy());

      // The first ancestor of the title that paints a background is the screen.
      let container = screen.getByText('Progress').parentElement!;
      const unpainted = ['', 'rgba(0, 0, 0, 0)'];
      while (unpainted.includes(getComputedStyle(container).backgroundColor)) {
        container = container.parentElement!;
      }
      const el = (text: string | RegExp) => screen.getByText(text);
      const color = (text: string | RegExp) => getComputedStyle(el(text)).color;
      const fill = (node: Element) => getComputedStyle(node).backgroundColor;
      const statCard = el('Total Exposures').parentElement!;
      const ratingCard = el('/5').parentElement!;
      const categoryCard = el('Fruit').parentElement!;
      const tag = el(/· 15$/);
      // Three exposures is below EARLY_EXPOSURES, so the "Great start" message shows.
      const message = /^Great start!/;
      const encouragement = getComputedStyle(el(message).parentElement!);
      const c = theme.colors;
      expect({
        background: fill(container),
        title: color('Progress'),
        subtitle: color('Track your journey'),
        statCard: fill(statCard),
        statNumber: getComputedStyle(statCard.firstElementChild!).color,
        statLabel: color('Total Exposures'),
        sectionTitle: color('Average Acceptance'),
        ratingCard: fill(ratingCard),
        ratingNumber: color('4.0'),
        ratingLabel: color('/5'),
        tag: { background: fill(tag), color: getComputedStyle(tag).color },
        foodRow: fill(el('Apple').parentElement!.parentElement!),
        foodName: color('Apple'),
        foodCount: color('3/15'),
        stageLabel: color('Tolerate'),
        categoryCard: fill(categoryCard),
        categoryCount: getComputedStyle(categoryCard.children[1]).color,
        categoryLabel: color('Fruit'),
        encouragement: {
          background: encouragement.backgroundColor,
          border: encouragement.borderLeftColor,
          text: color(message),
        },
      }).toEqual({
        background: rgb(c.background),
        title: rgb(c.text),
        subtitle: rgb(c.textSecondary),
        statCard: rgb(c.cardBackground),
        statNumber: rgb(c.primaryStrong),
        statLabel: rgb(c.textSecondary),
        sectionTitle: rgb(c.text),
        ratingCard: rgb(c.cardBackground),
        ratingNumber: rgb(c.primaryStrong),
        ratingLabel: rgb(c.textSecondary),
        tag: { background: rgb(c.borderLight), color: rgb(c.textSecondary) },
        foodRow: rgb(c.cardBackground),
        foodName: rgb(c.text),
        foodCount: rgb(c.textSecondary),
        stageLabel: rgb(c.text),
        categoryCard: rgb(c.cardBackground),
        categoryCount: rgb(c.text),
        categoryLabel: rgb(c.textSecondary),
        encouragement: {
          background: rgb(c.primaryLight),
          border: rgb(c.primary),
          text: rgb(c.text),
        },
      });
    });
  });
});
