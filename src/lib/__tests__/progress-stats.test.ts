import {
  calcProgressStats,
  getEncouragementMessage,
  type ProgressStats,
  type StatsFood,
  type StatsExposure,
} from '../progress-stats';

const NOW = new Date('2026-04-26T12:00:00Z').getTime();
const DAY = 24 * 60 * 60 * 1000;

const food = (overrides: Partial<StatsFood> & { id: string; name: string; category: string }): StatsFood => ({
  isSafeFood: false,
  ...overrides,
});

const expo = (overrides: Partial<StatsExposure> & { foodId: string; stage: string; occurredAt: Date | number }): StatsExposure => ({
  rating: null,
  ...overrides,
});

describe('calcProgressStats', () => {
  it('returns zeroed stats for empty inputs', () => {
    const stats = calcProgressStats([], [], 'typical', NOW);
    expect(stats).toEqual({
      totalFoods: 0,
      totalExposures: 0,
      safeFoods: 0,
      stageCounts: {},
      categoryCounts: {},
      weeklyExposures: 0,
      avgRating: 0,
      foodsNearTarget: 0,
      foodProgress: [],
    });
  });

  it('falls back to Date.now() when called without an explicit `now`', () => {
    // Default-arg branch: every other test passes NOW explicitly, so the
    // `now: number = Date.now()` fallback was uncovered. Empty inputs make
    // the assertion deterministic — no field depends on the wall clock.
    const stats = calcProgressStats([], [], 'typical');
    expect(stats.totalFoods).toBe(0);
    expect(stats.weeklyExposures).toBe(0);
  });

  it('counts safe foods from the foods table independent of exposures', () => {
    const foods = [
      food({ id: 'a', name: 'Apple', category: 'fruit', isSafeFood: true }),
      food({ id: 'b', name: 'Broccoli', category: 'vegetable', isSafeFood: false }),
      food({ id: 'c', name: 'Chicken', category: 'protein', isSafeFood: true }),
    ];
    const stats = calcProgressStats(foods, [], 'typical', NOW);
    expect(stats.safeFoods).toBe(2);
    expect(stats.categoryCounts).toEqual({ fruit: 1, vegetable: 1, protein: 1 });
  });

  it('tracks the highest stage reached per food', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'tolerate', occurredAt: NOW }),
      expo({ foodId: 'a', stage: 'taste', occurredAt: NOW }),
      expo({ foodId: 'a', stage: 'smell', occurredAt: NOW }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.totalFoods).toBe(1);
    expect(stats.stageCounts).toEqual({ taste: 1 });
  });

  it('computes weekly exposures within the trailing 7-day window', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW - DAY }),       // 1 day ago — in
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW - 6 * DAY }),   // 6 days ago — in
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW - 8 * DAY }),   // 8 days ago — out
      expo({ foodId: 'a', stage: 'eat', occurredAt: new Date(NOW - 2 * DAY) }), // Date instance — in
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.weeklyExposures).toBe(3);
    expect(stats.totalExposures).toBe(4);
  });

  /**
   * "This Week" is today plus the six local calendar days before it — the
   * same local-day bucketing every other date surface uses. A rolling 168-hour
   * window counted the afternoon of seven days ago but not its morning, and a
   * backdated row (stored at local midnight) fell in or out depending on the
   * time of day the Progress tab was opened.
   */
  it('counts this week by local calendar day, not a rolling 168 hours', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const now = new Date(2026, 5, 15, 14, 0).getTime();
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: new Date(2026, 5, 8, 15, 0) }),  // 7 days ago, later in the day — out
      expo({ foodId: 'a', stage: 'eat', occurredAt: new Date(2026, 5, 9, 0, 0) }),   // 6 days ago, local midnight — in
      expo({ foodId: 'a', stage: 'eat', occurredAt: new Date(2026, 5, 15, 9, 0) }),  // today — in
    ];
    expect(calcProgressStats(foods, exposures, 'typical', now).weeklyExposures).toBe(2);
  });

  it('keeps the whole sixth day in the window just after midnight', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const now = new Date(2026, 5, 15, 0, 30).getTime();
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: new Date(2026, 5, 9, 0, 10) }),  // 6 days ago, early — in
      expo({ foodId: 'a', stage: 'eat', occurredAt: new Date(2026, 5, 8, 23, 0) }),  // 7 days ago — out
    ];
    expect(calcProgressStats(foods, exposures, 'typical', now).weeklyExposures).toBe(1);
  });

  it('averages ratings only over exposures that have a rating', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 4 }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 5 }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: null }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.avgRating).toBe(4.5);
  });

  it('returns avgRating === 0 when no exposures carry a rating', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [expo({ foodId: 'a', stage: 'eat', occurredAt: NOW })];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.avgRating).toBe(0);
  });

  it('ignores non-finite ratings (NaN, Infinity) so a corrupt row does not poison avgRating', () => {
    // Same defensive-shield class as v0.5.95 (calcExposureProgress NaN guard) and
    // v0.5.101 (profile fallback): the exposures.rating SQLite column has no
    // numeric-range constraint at the DB layer (zod's .int().min(1).max(5)
    // gates form input but a future Convex sync drift / hand-edited dev DB /
    // CSV import could persist NaN or Infinity). Previously `if (rating != null)`
    // accepted both, then `totalRating += NaN` poisoned the entire average.
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 4 }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: NaN }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: Infinity }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: -Infinity }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 2 }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.avgRating).toBe(3); // (4 + 2) / 2, not NaN
  });

  it('returns avgRating === 0 when every rating is non-finite (no surviving samples)', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: NaN }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: Infinity }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.avgRating).toBe(0);
  });

  it('ignores out-of-range ratings (< 1 or > 5) so a corrupt row does not skew avgRating', () => {
    // Same defensive-shield class as v0.5.106 (NaN/Infinity rating guard):
    // the v0.5.82 schema validates rating ∈ {1..5} at the form boundary, but
    // the exposures.rating SQLite column has no range CHECK on legacy rows,
    // and a future Convex sync / hand-edited dev DB / CSV import could
    // persist rating=0 (drags avgRating toward 0) or rating=7 (inflates
    // past the 5-cap gauge). Previously `Number.isFinite(rating)` accepted
    // both. Now the gate is typeof + [1, 5] range — uniform with the schema
    // contract.
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 4 }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 0 }),    // below 1 — skip
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: -1 }),   // negative — skip
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 6 }),    // above 5 — skip
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 100 }),  // far above — skip
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 2 }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.avgRating).toBe(3); // (4 + 2) / 2, not skewed by 0/-1/6/100
  });

  it('accepts boundary ratings (1 and 5) so a future contributor tightening the range fails loudly', () => {
    // Regression lock for the inclusive [1, 5] contract. A future "simplification"
    // changing the gate to rating > 1 && rating < 5 (or rating >= 2 && rating <= 4)
    // would silently drop the most clinically-meaningful endpoints — Refused (1) and
    // Enjoyed (5) — from every avg. This test fails on either narrowing.
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures = [
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 1 }),
      expo({ foodId: 'a', stage: 'eat', occurredAt: NOW, rating: 5 }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.avgRating).toBe(3); // (1 + 5) / 2 — both ends contributed
  });

  it('builds per-food progress sorted by pct descending then count descending, dropping zero-exposure foods', () => {
    const foods = [
      food({ id: 'a', name: 'Apple', category: 'fruit' }),       // 6 → pct 0.4
      food({ id: 'b', name: 'Broccoli', category: 'vegetable' }), // 12 → pct 0.8
      food({ id: 'c', name: 'Chicken', category: 'protein' }),   // 0 → dropped
      food({ id: 'd', name: 'Dough', category: 'grain' }),       // 12 → pct 0.8 (tie, count tie)
    ];
    const exposures: StatsExposure[] = [];
    for (let i = 0; i < 6; i++) exposures.push(expo({ foodId: 'a', stage: 'eat', occurredAt: NOW }));
    for (let i = 0; i < 12; i++) exposures.push(expo({ foodId: 'b', stage: 'eat', occurredAt: NOW }));
    for (let i = 0; i < 12; i++) exposures.push(expo({ foodId: 'd', stage: 'eat', occurredAt: NOW }));

    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.foodProgress.map((r) => r.foodId)).toEqual(['b', 'd', 'a']);
    expect(stats.foodProgress[0]).toMatchObject({ current: 12, threshold: 15, reached: false });
    expect(stats.foodProgress[2].pct).toBeCloseTo(0.4);
  });

  it('breaks full ties by name, case-insensitively, then by id, so the top 10 does not depend on row order', () => {
    // The Progress query has no orderBy, and every food past the threshold
    // ties at pct 1. Without a name tie-break, which 10 show is SQLite's call.
    const foods = [
      food({ id: 'z2', name: 'Zucchini', category: 'vegetable' }),
      food({ id: 'c', name: 'carrot', category: 'vegetable' }),
      food({ id: 'z1', name: 'Zucchini', category: 'vegetable' }),
      food({ id: 'b', name: 'Banana', category: 'fruit' }),
    ];
    const exposures: StatsExposure[] = [];
    for (const f of foods) {
      for (let i = 0; i < 15; i++) exposures.push(expo({ foodId: f.id, stage: 'eat', occurredAt: NOW }));
    }

    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.foodProgress.map((r) => r.foodId)).toEqual(['b', 'c', 'z1', 'z2']);
    // Input order must not matter.
    const reversed = calcProgressStats([...foods].reverse(), exposures, 'typical', NOW);
    expect(reversed.foodProgress.map((r) => r.foodId)).toEqual(['b', 'c', 'z1', 'z2']);
  });

  it('flags foodsNearTarget at >=80% but excludes those that already reached the threshold', () => {
    const foods = [
      food({ id: 'a', name: 'Apple', category: 'fruit' }),       // 12/15 = 0.8 → near
      food({ id: 'b', name: 'Broccoli', category: 'vegetable' }), // 15/15 = reached
      food({ id: 'c', name: 'Chicken', category: 'protein' }),   // 5/15 = below
    ];
    const exposures: StatsExposure[] = [];
    for (let i = 0; i < 12; i++) exposures.push(expo({ foodId: 'a', stage: 'eat', occurredAt: NOW }));
    for (let i = 0; i < 15; i++) exposures.push(expo({ foodId: 'b', stage: 'eat', occurredAt: NOW }));
    for (let i = 0; i < 5; i++) exposures.push(expo({ foodId: 'c', stage: 'eat', occurredAt: NOW }));

    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.foodsNearTarget).toBe(1);
  });

  it('skips unknown stage strings when computing stageCounts but still counts foods toward totalFoods', () => {
    const foods = [
      food({ id: 'a', name: 'Apple', category: 'fruit' }),
      food({ id: 'b', name: 'Broccoli', category: 'vegetable' }),
    ];
    const exposures = [
      // Food a: only legacy/unknown stage strings — should land in totalFoods
      // (still a "food tried") but not in stageCounts (no valid stage to bucket).
      expo({ foodId: 'a', stage: 'mystery', occurredAt: NOW }),
      expo({ foodId: 'a', stage: 'legacy_taste', occurredAt: NOW }),
      // Food b: a real stage — buckets normally.
      expo({ foodId: 'b', stage: 'eat', occurredAt: NOW }),
    ];
    const stats = calcProgressStats(foods, exposures, 'typical', NOW);
    expect(stats.totalFoods).toBe(2);
    expect(stats.totalExposures).toBe(3);
    expect(stats.stageCounts).toEqual({ eat: 1 });
  });

  it('buckets unknown food categories under "other" instead of leaking phantom keys', () => {
    // Same defensive-shield class as v0.5.84 (getCategoryConfig fallback): the
    // foods.category SQLite column has no enum constraint at the DB layer, so
    // a row with category 'legume' (CSV import, dev-DB hand-edit, future
    // Convex sync drift) would previously land as categoryCounts.legume = 1
    // — invisible at render time because the Progress tab iterates over
    // FOOD_CATEGORIES, silently dropping the food from the category grid.
    // The 'other' bucket is the canonical "I don't know" slot already in the
    // enum, so unknown categories collapse there and stay visible.
    const foods = [
      food({ id: 'a', name: 'Apple', category: 'fruit' }),
      food({ id: 'b', name: 'Lentils', category: 'legume' }),
      food({ id: 'c', name: 'Quinoa', category: 'pseudograin' }),
      food({ id: 'd', name: 'Other thing', category: 'other' }),
    ];
    const stats = calcProgressStats(foods, [], 'typical', NOW);
    expect(stats.categoryCounts).toEqual({ fruit: 1, other: 3 });
    expect(stats.categoryCounts.legume).toBeUndefined();
    expect(stats.categoryCounts.pseudograin).toBeUndefined();
  });

  it('respects the picky profile threshold (20)', () => {
    const foods = [food({ id: 'a', name: 'Apple', category: 'fruit' })];
    const exposures: StatsExposure[] = [];
    for (let i = 0; i < 16; i++) exposures.push(expo({ foodId: 'a', stage: 'eat', occurredAt: NOW }));

    const stats = calcProgressStats(foods, exposures, 'picky', NOW);
    expect(stats.foodProgress[0]).toMatchObject({
      current: 16,
      threshold: 20,
      reached: false,
    });
    expect(stats.foodProgress[0].pct).toBeCloseTo(0.8);
    expect(stats.foodsNearTarget).toBe(1);
  });
});

describe('getEncouragementMessage', () => {
  const baseStats = (overrides: Partial<ProgressStats> = {}): ProgressStats => ({
    totalFoods: 0,
    totalExposures: 0,
    safeFoods: 0,
    stageCounts: {},
    categoryCounts: {},
    weeklyExposures: 0,
    avgRating: 0,
    foodsNearTarget: 0,
    foodProgress: [],
    ...overrides,
  });

  it('greets a fresh user when no exposures logged', () => {
    expect(getEncouragementMessage(baseStats({ totalExposures: 0 }), 'typical')).toMatch(
      /every journey begins/i,
    );
  });

  it('encourages early users with fewer than 10 exposures', () => {
    expect(getEncouragementMessage(baseStats({ totalExposures: 5 }), 'typical')).toMatch(
      /great start/i,
    );
  });

  it('boundary: exactly 10 exposures is no longer "early" (uses 10+ branches)', () => {
    expect(getEncouragementMessage(baseStats({ totalExposures: 10 }), 'typical')).toMatch(
      /amazing progress/i,
    );
  });

  it('calls out near-target foods using the picky profile threshold (20)', () => {
    const stats = baseStats({
      totalExposures: 50,
      foodsNearTarget: 2,
      foodProgress: [
        {
          foodId: 'a',
          foodName: 'Apple',
          category: 'fruit',
          current: 17,
          threshold: 20,
          pct: 0.85,
          reached: false,
        },
      ],
    });
    expect(getEncouragementMessage(stats, 'picky')).toBe(
      '2 foods are getting close to the 20-exposure target!',
    );
  });

  it('uses the singular for exactly one near-target food', () => {
    const stats = baseStats({ totalExposures: 30, foodsNearTarget: 1 });
    expect(getEncouragementMessage(stats, 'typical')).toBe(
      '1 food is getting close to the 15-exposure target!',
    );
  });

  it('uses the explicit profile threshold instead of foodProgress[0].threshold', () => {
    // Regression: previously this branch read stats.foodProgress[0]?.threshold
    // (the threshold of the highest-pct food, which could be a *reached* food
    // by sort order) and fell back to a hardcoded 15. The signature now takes
    // FeedingProfile, so the threshold is derived from the profile and the
    // foodProgress[0] crutch is gone.
    const stats = baseStats({
      totalExposures: 30,
      foodsNearTarget: 1,
      foodProgress: [],
    });
    expect(getEncouragementMessage(stats, 'arfid')).toContain('30-exposure');
    expect(getEncouragementMessage(stats, 'typical')).toContain('15-exposure');
  });

  it('celebrates established users with 10+ exposures and nothing near target', () => {
    const stats = baseStats({ totalExposures: 30, foodsNearTarget: 0 });
    expect(getEncouragementMessage(stats, 'typical')).toMatch(/amazing progress/i);
  });
});
