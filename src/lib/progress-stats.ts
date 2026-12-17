import { type ExposureStage, toFoodCategory } from './constants';
import { calcExposureProgress, getThresholdForProfile, type FeedingProfile } from './thresholds';
import { getHighestStage } from './stage';
import { normalizeNameKey } from './utils';

export interface StatsFood {
  id: string;
  name: string;
  category: string;
  isSafeFood?: boolean | null;
}

export interface StatsExposure {
  foodId: string;
  stage: string;
  rating?: number | null;
  occurredAt: Date | number;
}

export interface FoodProgressRow {
  foodId: string;
  foodName: string;
  category: string;
  current: number;
  threshold: number;
  pct: number;
  reached: boolean;
}

export interface ProgressStats {
  totalFoods: number;
  totalExposures: number;
  safeFoods: number;
  stageCounts: Record<string, number>;
  categoryCounts: Record<string, number>;
  weeklyExposures: number;
  avgRating: number;
  foodsNearTarget: number;
  foodProgress: FoodProgressRow[];
}

const NEAR_TARGET_PCT = 0.8;

export function calcProgressStats(
  foods: readonly StatsFood[],
  exposures: readonly StatsExposure[],
  profile: FeedingProfile,
  now: number = Date.now(),
): ProgressStats {
  // Bucket exposures by foodId so we can run highest-stage selection
  // through the canonical getHighestStage helper (skips unknown stage
  // strings, matching foods.tsx + index.tsx). Counts and ratings still
  // accumulate in the same single pass.
  const exposuresByFood = new Map<string, StatsExposure[]>();
  const exposureCountPerFood: Record<string, number> = {};
  let totalRating = 0;
  let ratingCount = 0;

  for (const exp of exposures) {
    const foodId = exp.foodId;
    exposureCountPerFood[foodId] = (exposureCountPerFood[foodId] || 0) + 1;

    const bucket = exposuresByFood.get(foodId);
    if (bucket) bucket.push(exp);
    else exposuresByFood.set(foodId, [exp]);

    // Range-gate rating accumulation to the v0.5.82 schema contract
    // ([1, 5] integer). Same drift class as v0.5.106 (which closed the
    // NaN/Infinity half via Number.isFinite): a corrupted exposures.rating
    // SQLite row (future Convex sync drift, hand-edited dev DB, CSV import)
    // carrying rating=0 would drag avgRating toward zero (3+0)/2=1.5 instead
    // of dropping the row, and rating=7 would push avgRating above the
    // 5-cap, making the Progress-tab gauge render past full. The typeof+
    // range check subsumes the NaN/Infinity guard (NaN >= 1 is false,
    // Infinity <= 5 is false), so the contract is now uniform with the
    // schema boundary.
    const rating = exp.rating;
    if (typeof rating === 'number' && rating >= 1 && rating <= 5) {
      totalRating += rating;
      ratingCount++;
    }
  }

  const highestStagePerFood: Record<string, ExposureStage> = {};
  const stageCounts: Record<string, number> = {};
  for (const [foodId, bucket] of exposuresByFood) {
    const highest = getHighestStage(bucket);
    if (!highest) continue;
    highestStagePerFood[foodId] = highest;
    stageCounts[highest] = (stageCounts[highest] || 0) + 1;
  }

  const categoryCounts: Record<string, number> = {};
  for (const food of foods) {
    const bucket = toFoodCategory(food.category);
    categoryCounts[bucket] = (categoryCounts[bucket] || 0) + 1;
  }

  // Today plus the six local calendar days before it. A rolling 168-hour
  // window split the seventh day by time of day, so a backdated row (stored
  // at local midnight) counted or not depending on when the tab was opened.
  // setDate, not a millisecond offset, so a DST change cannot shift the edge.
  const windowStart = new Date(now);
  windowStart.setHours(0, 0, 0, 0);
  windowStart.setDate(windowStart.getDate() - 6);
  const weekStart = windowStart.getTime();
  const weeklyExposures = exposures.filter((e) => {
    const ts = e.occurredAt instanceof Date ? e.occurredAt.getTime() : e.occurredAt;
    return ts >= weekStart;
  }).length;

  const foodProgress: FoodProgressRow[] = foods
    .map((food) => {
      const count = exposureCountPerFood[food.id] || 0;
      const { current, threshold, pct, reached } = calcExposureProgress(count, profile);
      return {
        foodId: food.id,
        foodName: food.name,
        category: food.category,
        current,
        threshold,
        pct,
        reached,
      };
    })
    .filter((row) => row.current > 0)
    // Name, then id, settle full ties: every food past the threshold ties at
    // pct 1, and the Progress query has no orderBy, so without them the top 10
    // would depend on SQLite's row order. Code-unit comparison of the
    // normalised key, not localeCompare, so the order does not hang on the
    // device's Intl support.
    .sort((a, b) => {
      const byProgress = b.pct - a.pct || b.current - a.current;
      if (byProgress !== 0) return byProgress;
      const ka = normalizeNameKey(a.foodName);
      const kb = normalizeNameKey(b.foodName);
      if (ka !== kb) return ka < kb ? -1 : 1;
      return a.foodId < b.foodId ? -1 : a.foodId > b.foodId ? 1 : 0;
    });

  const foodsNearTarget = foodProgress.filter(
    (r) => !r.reached && r.pct >= NEAR_TARGET_PCT,
  ).length;

  return {
    // "Foods Tried" — any food with at least one exposure, regardless of
    // whether the stage strings were valid. This is independent from stageCounts,
    // which gates on getHighestStage and so drops foods whose every exposure
    // carries an unknown stage.
    totalFoods: Object.keys(exposureCountPerFood).length,
    totalExposures: exposures.length,
    safeFoods: foods.filter((f) => f.isSafeFood).length,
    stageCounts,
    categoryCounts,
    weeklyExposures,
    avgRating: ratingCount > 0 ? totalRating / ratingCount : 0,
    foodsNearTarget,
    foodProgress,
  };
}

const EARLY_EXPOSURES = 10;

export function getEncouragementMessage(
  stats: ProgressStats,
  profile: FeedingProfile,
): string {
  if (stats.totalExposures === 0) {
    return 'Every journey begins with a single step. Start logging exposures today!';
  }
  if (stats.totalExposures < EARLY_EXPOSURES) {
    return 'Great start! Keep going — consistency is key to helping little tongues learn.';
  }
  if (stats.foodsNearTarget > 0) {
    const threshold = getThresholdForProfile(profile);
    const foods = stats.foodsNearTarget === 1 ? 'food is' : 'foods are';
    return `${stats.foodsNearTarget} ${foods} getting close to the ${threshold}-exposure target!`;
  }
  return 'Amazing progress! Your consistency is making a real difference.';
}
