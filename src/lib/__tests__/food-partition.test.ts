import {
  partitionSafeFoods,
  getEmptyStateKind,
  buildFoodsWithStats,
  filterFoods,
  resolveSelectedFoodId,
  computeStageCounts,
  findDuplicateFood,
  findDuplicateFoodGroups,
} from '../food-partition';

type F = { id: string; name: string; isSafeFood: boolean };

const mk = (id: string, isSafeFood: boolean, name = id): F => ({ id, name, isSafeFood });

describe('partitionSafeFoods', () => {
  it('returns empty arrays for empty input', () => {
    expect(partitionSafeFoods([])).toEqual({ safeFoods: [], otherFoods: [] });
  });

  it('splits safe and non-safe foods preserving order', () => {
    const list = [mk('a', false), mk('b', true), mk('c', false), mk('d', true)];
    const { safeFoods, otherFoods } = partitionSafeFoods(list);
    expect(safeFoods.map((f) => f.id)).toEqual(['b', 'd']);
    expect(otherFoods.map((f) => f.id)).toEqual(['a', 'c']);
  });

  it('returns all in otherFoods when none are safe', () => {
    const list = [mk('a', false), mk('b', false)];
    expect(partitionSafeFoods(list)).toEqual({ safeFoods: [], otherFoods: list });
  });

  it('returns all in safeFoods when every entry is safe', () => {
    const list = [mk('a', true), mk('b', true)];
    expect(partitionSafeFoods(list)).toEqual({ safeFoods: list, otherFoods: [] });
  });

  it('coerces truthy non-boolean isSafeFood values', () => {
    const list = [
      { id: 'a', name: 'a', isSafeFood: 1 as unknown as boolean },
      { id: 'b', name: 'b', isSafeFood: 0 as unknown as boolean },
      { id: 'c', name: 'c', isSafeFood: null as unknown as boolean },
    ];
    const { safeFoods, otherFoods } = partitionSafeFoods(list);
    expect(safeFoods.map((f) => f.id)).toEqual(['a']);
    expect(otherFoods.map((f) => f.id)).toEqual(['b', 'c']);
  });
});

describe('buildFoodsWithStats', () => {
  type Food = { id: string; name: string; category: string };
  const food = (id: string, name = id): Food => ({ id, name, category: 'fruit' });

  it('returns empty array when no foods are passed', () => {
    expect(buildFoodsWithStats([], [])).toEqual([]);
  });

  it('returns foods with zero exposureCount and undefined highestStage when exposures empty', () => {
    const result = buildFoodsWithStats([food('a'), food('b')], []);
    expect(result).toEqual([
      { id: 'a', name: 'a', category: 'fruit', exposureCount: 0, highestStage: undefined },
      { id: 'b', name: 'b', category: 'fruit', exposureCount: 0, highestStage: undefined },
    ]);
  });

  it('counts exposures per food and tracks the highest reached stage', () => {
    const exposures = [
      { foodId: 'a', stage: 'tolerate' },
      { foodId: 'a', stage: 'taste' },
      { foodId: 'a', stage: 'smell' },
      { foodId: 'b', stage: 'eat' },
    ];
    const result = buildFoodsWithStats([food('a'), food('b'), food('c')], exposures);
    expect(result[0]).toMatchObject({ id: 'a', exposureCount: 3, highestStage: 'taste' });
    expect(result[1]).toMatchObject({ id: 'b', exposureCount: 1, highestStage: 'eat' });
    expect(result[2]).toMatchObject({ id: 'c', exposureCount: 0, highestStage: undefined });
  });

  it('skips unknown stage strings when computing highestStage', () => {
    const exposures = [
      { foodId: 'a', stage: 'mystery' },
      { foodId: 'a', stage: 'smell' },
      { foodId: 'a', stage: 'bogus' },
    ];
    const result = buildFoodsWithStats([food('a')], exposures);
    expect(result[0]).toMatchObject({ exposureCount: 3, highestStage: 'smell' });
  });

  it('returns undefined highestStage when every exposure has an unknown stage', () => {
    const exposures = [
      { foodId: 'a', stage: 'mystery' },
      { foodId: 'a', stage: 'bogus' },
    ];
    const result = buildFoodsWithStats([food('a')], exposures);
    expect(result[0]).toMatchObject({ exposureCount: 2, highestStage: undefined });
  });

  it('preserves food order from the input list', () => {
    const result = buildFoodsWithStats(
      [food('z'), food('a'), food('m')],
      [{ foodId: 'a', stage: 'eat' }],
    );
    expect(result.map((f) => f.id)).toEqual(['z', 'a', 'm']);
  });

  it('ignores exposures whose foodId does not match any food', () => {
    const result = buildFoodsWithStats(
      [food('a')],
      [
        { foodId: 'a', stage: 'taste' },
        { foodId: 'orphan', stage: 'eat' },
      ],
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 'a', exposureCount: 1, highestStage: 'taste' });
  });
});

describe('getEmptyStateKind', () => {
  it('returns "none" when no foods exist at all', () => {
    expect(getEmptyStateKind(0, 0)).toBe('none');
  });

  it('returns "filtered" when foods exist but filter yields zero', () => {
    expect(getEmptyStateKind(5, 0)).toBe('filtered');
  });

  it('returns "has-results" when filter yields at least one match', () => {
    expect(getEmptyStateKind(5, 3)).toBe('has-results');
  });

  it('returns "has-results" when every food matches the filter', () => {
    expect(getEmptyStateKind(5, 5)).toBe('has-results');
  });
});

describe('computeStageCounts', () => {
  it('returns an empty object when no exposures are passed', () => {
    expect(computeStageCounts([])).toEqual({});
  });

  it('counts each food once at its highest reached stage', () => {
    const exposures = [
      { foodId: 'a', stage: 'tolerate' },
      { foodId: 'a', stage: 'taste' },
      { foodId: 'a', stage: 'smell' },
      { foodId: 'b', stage: 'eat' },
      { foodId: 'c', stage: 'touch' },
    ];
    expect(computeStageCounts(exposures)).toEqual({
      taste: 1,
      eat: 1,
      touch: 1,
    });
  });

  it('aggregates multiple foods reaching the same highest stage', () => {
    const exposures = [
      { foodId: 'a', stage: 'taste' },
      { foodId: 'b', stage: 'taste' },
      { foodId: 'b', stage: 'tolerate' },
      { foodId: 'c', stage: 'eat' },
    ];
    expect(computeStageCounts(exposures)).toEqual({ taste: 2, eat: 1 });
  });

  it('skips foods whose every exposure has an unknown stage', () => {
    const exposures = [
      { foodId: 'a', stage: 'mystery' },
      { foodId: 'a', stage: 'bogus' },
      { foodId: 'b', stage: 'eat' },
    ];
    expect(computeStageCounts(exposures)).toEqual({ eat: 1 });
  });

  it('uses the highest known stage when unknown stages are mixed in', () => {
    const exposures = [
      { foodId: 'a', stage: 'mystery' },
      { foodId: 'a', stage: 'smell' },
      { foodId: 'a', stage: 'bogus' },
    ];
    expect(computeStageCounts(exposures)).toEqual({ smell: 1 });
  });
});

describe('filterFoods', () => {
  type Item = { id: string; name: string; category: string };
  const apple = { id: '1', name: 'Apple', category: 'fruit' };
  const broccoli = { id: '2', name: 'Broccoli', category: 'vegetable' };
  const bread = { id: '3', name: 'Bread', category: 'grain' };
  const banana = { id: '4', name: 'Banana', category: 'fruit' };
  const list: Item[] = [apple, broccoli, bread, banana];

  it('returns every food when search is empty and category is "all"', () => {
    expect(filterFoods(list, '', 'all')).toEqual(list);
  });

  it('returns a copy, not the same reference, on the no-op path', () => {
    const result = filterFoods(list, '', 'all');
    expect(result).not.toBe(list);
    expect(result).toEqual(list);
  });

  it('matches name case-insensitively', () => {
    expect(filterFoods(list, 'APP', 'all').map((f) => f.id)).toEqual(['1']);
    expect(filterFoods(list, 'app', 'all').map((f) => f.id)).toEqual(['1']);
  });

  it('matches anywhere in the name (substring)', () => {
    expect(filterFoods(list, 'an', 'all').map((f) => f.id)).toEqual(['4']);
  });

  it('filters by category when search is empty', () => {
    expect(filterFoods(list, '', 'fruit').map((f) => f.id)).toEqual(['1', '4']);
  });

  it('combines search and category (AND)', () => {
    expect(filterFoods(list, 'b', 'fruit').map((f) => f.id)).toEqual(['4']);
    expect(filterFoods(list, 'b', 'grain').map((f) => f.id)).toEqual(['3']);
  });

  it('returns empty when nothing matches', () => {
    expect(filterFoods(list, 'xyz', 'all')).toEqual([]);
    expect(filterFoods(list, '', 'dairy')).toEqual([]);
  });

  it('treats whitespace-only search as empty (no narrowing)', () => {
    expect(filterFoods(list, '   ', 'all')).toEqual(list);
  });

  it('returns empty for an empty input list', () => {
    expect(filterFoods([], 'apple', 'all')).toEqual([]);
  });

  describe('matches on normalizeNameKey, like the duplicate check', () => {
    // A parent cannot see these differences, so search must not depend on them.
    const cafe = { id: '5', name: 'Café Latte', category: 'dairy' }; // precomposed é
    const redApple = { id: '6', name: 'Red  Apple', category: 'fruit' }; // double space
    const items: Item[] = [cafe, redApple];

    it('finds a precomposed name from a decomposed query', () => {
      expect(filterFoods(items, 'café', 'all').map((f) => f.id)).toEqual(['5']);
    });

    it('finds a decomposed name from a precomposed query', () => {
      const decomposed = { id: '7', name: 'Café', category: 'dairy' };
      expect(filterFoods([decomposed], 'café', 'all').map((f) => f.id)).toEqual(['7']);
    });

    it('ignores runs of inner whitespace in the name and the query', () => {
      expect(filterFoods(items, 'red apple', 'all').map((f) => f.id)).toEqual(['6']);
      expect(filterFoods(items, 'red   apple', 'all').map((f) => f.id)).toEqual(['6']);
    });
  });

  describe('non-string drift defense', () => {
    // Pin the defensive coercion at the helper boundary. Form-state
    // callers always pass strings today, but the helper is exported and
    // a future caller (deep-link param, CSV import, rehydrated MMKV)
    // could deliver null/undefined/number. Without the guard,
    // `search.trim()` throws TypeError and crashes the Foods tab.
    it('treats null search as empty (no narrowing, no throw)', () => {
      expect(filterFoods(list, null as unknown as string, 'all')).toEqual(list);
    });

    it('treats undefined search as empty (no narrowing, no throw)', () => {
      expect(filterFoods(list, undefined as unknown as string, 'all')).toEqual(list);
    });

    it('treats numeric search as empty (regression lock for typeof gate)', () => {
      expect(filterFoods(list, 42 as unknown as string, 'all')).toEqual(list);
    });

    it('treats null category as "all" (no false-empty result)', () => {
      expect(filterFoods(list, '', null as unknown as string)).toEqual(list);
    });

    it('treats undefined category as "all" (no false-empty result)', () => {
      expect(filterFoods(list, '', undefined as unknown as string)).toEqual(list);
    });

    it('treats numeric category as "all" (regression lock for typeof gate)', () => {
      expect(filterFoods(list, '', 42 as unknown as string)).toEqual(list);
    });

    it('combines non-string search with valid category cleanly', () => {
      // null search collapses to empty (no narrowing); category still
      // filters to 'fruit'. Pins that the two guards operate independently.
      expect(filterFoods(list, null as unknown as string, 'fruit').map((f) => f.id))
        .toEqual(['1', '4']);
    });
  });

  // A stored category outside FOOD_CATEGORIES (a pre-CHECK legacy row) shows
  // the Other badge on its card and counts as Other on Progress, so the
  // Other chip must list it too.
  describe('unknown stored category', () => {
    const lentils = { id: '5', name: 'Lentils', category: 'legume' };
    const juice = { id: '6', name: 'Juice', category: 'other' };

    it('lists it under the Other chip', () => {
      expect(filterFoods([apple, lentils, juice], '', 'other').map((f) => f.id))
        .toEqual(['5', '6']);
    });

    it('does not list it under a named category', () => {
      expect(filterFoods([apple, lentils], '', 'fruit').map((f) => f.id)).toEqual(['1']);
    });
  });
});

describe('findDuplicateFood — excludeId (rename self-collision)', () => {
  const foods = [
    { id: '1', name: 'Apple' },
    { id: '2', name: 'Banana' },
  ];

  it('does not match the excluded row itself (renaming a food to its own name)', () => {
    expect(findDuplicateFood(foods, 'Apple', '1')).toBeUndefined();
  });

  it('allows a case-only or whitespace-only rename of the excluded row', () => {
    expect(findDuplicateFood(foods, 'apple', '1')).toBeUndefined();
    expect(findDuplicateFood(foods, '  APPLE  ', '1')).toBeUndefined();
  });

  it('still reports a collision with a different row', () => {
    expect(findDuplicateFood(foods, 'Banana', '1')?.id).toBe('2');
    expect(findDuplicateFood(foods, ' banana ', '1')?.id).toBe('2');
  });

  it('behaves like the no-exclusion call when excludeId is blank or non-string', () => {
    expect(findDuplicateFood(foods, 'Apple', undefined)?.id).toBe('1');
    expect(findDuplicateFood(foods, 'Apple', null)?.id).toBe('1');
    expect(findDuplicateFood(foods, 'Apple', '')?.id).toBe('1');
    expect(findDuplicateFood(foods, 'Apple', '   ')?.id).toBe('1');
    expect(findDuplicateFood(foods, 'Apple', 42 as unknown as string)?.id).toBe('1');
  });

  it('skips only the excluded row when duplicates already exist', () => {
    const dupes = [
      { id: '1', name: 'Apple' },
      { id: '2', name: 'apple' },
    ];
    expect(findDuplicateFood(dupes, 'Apple', '1')?.id).toBe('2');
    expect(findDuplicateFood(dupes, 'Apple', '2')?.id).toBe('1');
  });

  it('returns undefined when the excluded row is the only match', () => {
    expect(findDuplicateFood([{ id: '9', name: 'Kiwi' }], 'Kiwi', '9')).toBeUndefined();
  });
});

describe('findDuplicateFood', () => {
  const foods = [
    { id: '1', name: 'Apple' },
    { id: '2', name: 'Chicken Nuggets' },
    { id: '3', name: '  Pear  ' },
  ];

  it('finds an exact-name duplicate', () => {
    expect(findDuplicateFood(foods, 'Apple')?.id).toBe('1');
  });

  it('finds a duplicate case-insensitively', () => {
    // "apple" vs "Apple" is the realistic double-add: autoCapitalize on the
    // form makes casing inconsistent across entry points.
    expect(findDuplicateFood(foods, 'apple')?.id).toBe('1');
    expect(findDuplicateFood(foods, 'CHICKEN nuggets')?.id).toBe('2');
  });

  it('ignores surrounding whitespace on both the candidate and existing rows', () => {
    expect(findDuplicateFood(foods, '  Apple ')?.id).toBe('1');
    expect(findDuplicateFood(foods, 'pear')?.id).toBe('3');
  });

  it('returns undefined when no food matches', () => {
    expect(findDuplicateFood(foods, 'Broccoli')).toBeUndefined();
  });

  it('returns undefined for empty and whitespace-only candidates', () => {
    // A blank name never counts as a duplicate — the schema's .min(1)
    // owns that rejection; this helper must not mask it by matching a
    // hypothetical blank-named row.
    expect(findDuplicateFood(foods, '')).toBeUndefined();
    expect(findDuplicateFood(foods, '   ')).toBeUndefined();
  });

  it('returns undefined for non-string candidates (drift defense)', () => {
    expect(findDuplicateFood(foods, null as unknown as string)).toBeUndefined();
    expect(findDuplicateFood(foods, undefined as unknown as string)).toBeUndefined();
    expect(findDuplicateFood(foods, 42 as unknown as string)).toBeUndefined();
  });

  it('skips rows whose name is not a string and still matches the rest', () => {
    const drifted = [
      { id: 'x', name: null as unknown as string },
      { id: '1', name: 'Apple' },
    ];
    expect(findDuplicateFood(drifted, 'apple')?.id).toBe('1');
  });

  it('returns the first match when multiple rows already collide', () => {
    const dupes = [
      { id: 'a', name: 'Apple' },
      { id: 'b', name: 'apple' },
    ];
    expect(findDuplicateFood(dupes, 'APPLE')?.id).toBe('a');
  });

  it('returns undefined on an empty food list', () => {
    expect(findDuplicateFood([], 'Apple')).toBeUndefined();
  });
});

describe('resolveSelectedFoodId', () => {
  const foods = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('keeps the selection when the food is still in the list', () => {
    expect(resolveSelectedFoodId(foods, 'b')).toBe('b');
  });

  it('clears the selection when the food was deleted from the list', () => {
    expect(resolveSelectedFoodId(foods, 'gone')).toBe('');
  });

  it('clears the selection when the list is empty', () => {
    expect(resolveSelectedFoodId([], 'a')).toBe('');
  });

  it("normalizes an empty selection to ''", () => {
    expect(resolveSelectedFoodId(foods, '')).toBe('');
  });

  it("normalizes null/undefined selections to ''", () => {
    expect(resolveSelectedFoodId(foods, null)).toBe('');
    expect(resolveSelectedFoodId(foods, undefined)).toBe('');
  });

  it("normalizes non-string selections to '' without matching a row", () => {
    expect(resolveSelectedFoodId(foods, 42 as unknown as string)).toBe('');
    expect(resolveSelectedFoodId(foods, {} as unknown as string)).toBe('');
  });

  it('matches ids exactly rather than by prefix or case', () => {
    expect(resolveSelectedFoodId(foods, 'A')).toBe('');
    expect(resolveSelectedFoodId([{ id: 'abc' }], 'ab')).toBe('');
  });
});

describe('findDuplicateFoodGroups', () => {
  const row = (id: string, name: string) => ({ id, name });

  it('returns no groups for a library with distinct names', () => {
    expect(findDuplicateFoodGroups([row('1', 'Apple'), row('2', 'Pear')])).toEqual([]);
  });

  it('returns no groups for an empty list', () => {
    expect(findDuplicateFoodGroups([])).toEqual([]);
  });

  it('groups rows whose names differ only by case', () => {
    const a = row('1', 'Apple');
    const b = row('2', 'apple');
    expect(findDuplicateFoodGroups([a, b, row('3', 'Pear')])).toEqual([[a, b]]);
  });

  it('groups rows whose names differ only by surrounding whitespace', () => {
    const a = row('1', 'Apple');
    const b = row('2', '  Apple  ');
    expect(findDuplicateFoodGroups([a, b])).toEqual([[a, b]]);
  });

  it('does not group near-misses that are genuinely different foods', () => {
    // The load-bearing negative: "Brocolli" and "Broccoli" normalize
    // differently, so the banner must stay silent rather than offering to
    // merge two foods a parent deliberately keeps apart.
    expect(findDuplicateFoodGroups([row('1', 'Brocolli'), row('2', 'Broccoli')])).toEqual([]);
    expect(findDuplicateFoodGroups([row('1', 'Apple'), row('2', 'Apples')])).toEqual([]);
  });

  it('keeps every member of a group of three', () => {
    const rows = [row('1', 'Apple'), row('2', 'APPLE'), row('3', 'apple ')];
    expect(findDuplicateFoodGroups(rows)).toEqual([rows]);
  });

  it('returns each distinct collision as its own group, in first-seen order', () => {
    const a1 = row('1', 'Pear');
    const b1 = row('2', 'Apple');
    const b2 = row('3', 'apple');
    const a2 = row('4', 'pear');
    expect(findDuplicateFoodGroups([a1, b1, b2, a2])).toEqual([
      [a1, a2],
      [b1, b2],
    ]);
  });

  it('preserves input order within a group', () => {
    const first = row('z', 'Apple');
    const second = row('a', 'apple');
    expect(findDuplicateFoodGroups([first, second])[0]).toEqual([first, second]);
  });

  it('skips rows with a non-string or blank name rather than grouping them together', () => {
    // Two rows that both normalize to '' are not duplicates of each other —
    // they are corrupt, and offering to merge them would destroy a row on the
    // strength of a missing name.
    const rows = [
      row('1', '   '),
      { id: '2', name: null as unknown as string },
      { id: '3', name: undefined as unknown as string },
      { id: '4', name: 42 as unknown as string },
    ];
    expect(findDuplicateFoodGroups(rows)).toEqual([]);
  });

  it('still groups the valid rows when a corrupt row sits between them', () => {
    const a = row('1', 'Apple');
    const b = row('3', 'apple');
    expect(
      findDuplicateFoodGroups([a, { id: '2', name: null as unknown as string }, b]),
    ).toEqual([[a, b]]);
  });
});

describe('food duplicate checks — visually identical spellings', () => {
  // "Crème" typed on a keyboard (precomposed è) vs pasted from a recipe site
  // (e + combining grave): the same name on screen, different code points.
  const NFC = 'Crème brûlée';
  const NFD = 'Crème brûlée';

  it('findDuplicateFood matches a decomposed spelling of an existing name', () => {
    expect(findDuplicateFood([{ id: 'a', name: NFC }], NFD)?.id).toBe('a');
  });

  it('findDuplicateFood matches a name that differs only in inner spacing', () => {
    expect(findDuplicateFood([{ id: 'a', name: 'Sweet potato' }], 'sweet   potato')?.id).toBe('a');
  });

  it('findDuplicateFood still tells near-miss spellings apart', () => {
    expect(findDuplicateFood([{ id: 'a', name: 'Sweet potato' }], 'Sweetpotato')).toBeUndefined();
  });

  it('findDuplicateFoodGroups groups NFC/NFD and inner-spacing twins', () => {
    const groups = findDuplicateFoodGroups([
      { id: 'a', name: NFC },
      { id: 'b', name: NFD },
      { id: 'c', name: 'Sweet potato' },
      { id: 'd', name: 'Sweet  Potato' },
    ]);
    expect(groups.map((g) => g.map((f) => f.id))).toEqual([['a', 'b'], ['c', 'd']]);
  });
});
