import {
  generateId,
  generateInviteCode,
  isValidInviteCode,
  formatDate,
  formatRelativeDate,
  getStartOfDay,
  deriveLocalEmailPart,
  isDisplayNameTaken,
  resolveCorrectedOccurredAt,
  resolveOccurredAt,
  MAX_BACKDATE_YEARS,
  toLocalDateInput,
  formatChildAge,
  ageInMonthsAt,
  isBeforeDateOfBirth,
} from '../utils';

describe('generateId', () => {
  it('returns a string', () => {
    expect(typeof generateId()).toBe('string');
  });

  it('returns unique values', () => {
    const ids = new Set(Array.from({ length: 100 }, () => generateId()));
    expect(ids.size).toBe(100);
  });

  it('returns valid UUID format', () => {
    const id = generateId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });
});

describe('generateInviteCode', () => {
  it('returns a 6-character string', () => {
    const code = generateInviteCode();
    expect(code).toHaveLength(6);
  });

  it('only contains allowed characters (no ambiguous chars)', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateInviteCode();
      expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
    }
  });

  it('generates different codes', () => {
    const codes = new Set(Array.from({ length: 50 }, () => generateInviteCode()));
    expect(codes.size).toBeGreaterThan(1);
  });
});

describe('isValidInviteCode', () => {
  it('accepts a generated invite code', () => {
    for (let i = 0; i < 50; i++) {
      expect(isValidInviteCode(generateInviteCode())).toBe(true);
    }
  });

  it('accepts a hand-crafted 6-char code using only allowed chars', () => {
    expect(isValidInviteCode('ABC234')).toBe(true);
    expect(isValidInviteCode('ZYXWVU')).toBe(true);
    expect(isValidInviteCode('234567')).toBe(true);
  });

  it('rejects strings shorter than 6 chars', () => {
    expect(isValidInviteCode('')).toBe(false);
    expect(isValidInviteCode('A')).toBe(false);
    expect(isValidInviteCode('ABC23')).toBe(false);
  });

  it('rejects strings longer than 6 chars', () => {
    expect(isValidInviteCode('ABC2345')).toBe(false);
    expect(isValidInviteCode('ABCDEFGH')).toBe(false);
  });

  it('rejects codes containing the visually-ambiguous letters O and I', () => {
    expect(isValidInviteCode('ABCO23')).toBe(false);
    expect(isValidInviteCode('ABCI23')).toBe(false);
  });

  it('rejects codes containing the visually-ambiguous digits 0 and 1', () => {
    expect(isValidInviteCode('ABC023')).toBe(false);
    expect(isValidInviteCode('ABC123')).toBe(false);
  });

  it('rejects lowercase letters (caller is responsible for uppercasing first)', () => {
    expect(isValidInviteCode('abc234')).toBe(false);
  });

  it('rejects punctuation and whitespace', () => {
    expect(isValidInviteCode('ABC-23')).toBe(false);
    expect(isValidInviteCode('ABC 23')).toBe(false);
    expect(isValidInviteCode('ABC.23')).toBe(false);
  });

  describe('non-string drift defense', () => {
    // Helper is typed (code: string | null | undefined) so the type system
    // blocks most direct callers, but the schema's .refine(isValidInviteCode)
    // contract and any future surface that bypasses .string().trim() upstream
    // (CSV import, JSON-RPC ingest, future Convex sync) could deliver a
    // non-string value. Without the typeof guard, code.length throws on
    // null/undefined. Matches the v0.5.124 (getNextStage/canBumpStage) and
    // v0.5.128 (getHighestStage) defensive-shield pattern.
    it('returns false for null', () => {
      expect(isValidInviteCode(null as unknown as string)).toBe(false);
    });

    it('returns false for undefined', () => {
      expect(isValidInviteCode(undefined as unknown as string)).toBe(false);
    });

    it('returns false for a number', () => {
      expect(isValidInviteCode(123456 as unknown as string)).toBe(false);
    });

    it('returns false for an object', () => {
      expect(isValidInviteCode({} as unknown as string)).toBe(false);
    });
  });
});

describe('formatDate', () => {
  it('formats date correctly', () => {
    const date = new Date(2026, 2, 26); // March 26, 2026
    const result = formatDate(date);
    expect(result).toContain('Mar');
    expect(result).toContain('26');
    expect(result).toContain('2026');
  });

  it('returns empty string for an invalid Date (defensive guard)', () => {
    // A row whose occurredAt was constructed from a corrupt timestamp
    // would previously surface "Invalid Date" verbatim through any direct
    // formatDate caller (the formatRelativeDate guard at v0.5.98 already
    // prevents that path; this closes the gap for direct callers).
    expect(formatDate(new Date('not a date'))).toBe('');
    expect(formatDate(new Date(NaN))).toBe('');
  });

  it('returns empty string when called with a non-Date value', () => {
    expect(formatDate(undefined as unknown as Date)).toBe('');
    expect(formatDate(null as unknown as Date)).toBe('');
  });
});

describe('formatRelativeDate', () => {
  it('returns "Today" for today', () => {
    expect(formatRelativeDate(new Date())).toBe('Today');
  });

  it('returns "Yesterday" for yesterday', () => {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    expect(formatRelativeDate(yesterday)).toBe('Yesterday');
  });

  it('returns "X days ago" for 2-6 days', () => {
    const threeDaysAgo = new Date();
    threeDaysAgo.setDate(threeDaysAgo.getDate() - 3);
    expect(formatRelativeDate(threeDaysAgo)).toBe('3 days ago');
  });

  it('returns formatted date for 7+ days', () => {
    const twoWeeksAgo = new Date();
    twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);
    const result = formatRelativeDate(twoWeeksAgo);
    expect(result).not.toContain('days ago');
  });

  it('returns "Yesterday" for late-evening logs viewed in the early morning', () => {
    // Calendar-day correctness: a parent logs an exposure at 11pm and
    // checks the dashboard at 1am the next day — only 2 wall-clock hours
    // separate the two, but they straddle midnight, so it should show
    // "Yesterday", not "Today". The pre-v0.5.49 implementation returned
    // "Today" because it floored a 2-hour diff to 0 days.
    jest.useFakeTimers().setSystemTime(new Date(2026, 4, 3, 1, 0, 0));
    const lateLastNight = new Date(2026, 4, 2, 23, 0, 0);
    expect(formatRelativeDate(lateLastNight)).toBe('Yesterday');
    jest.useRealTimers();
  });

  it('returns "Today" for a same-day log earlier in the day', () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 4, 3, 18, 0, 0));
    const sameDayMorning = new Date(2026, 4, 3, 7, 30, 0);
    expect(formatRelativeDate(sameDayMorning)).toBe('Today');
    jest.useRealTimers();
  });

  it('returns "Today" for future-dated rows (defensive)', () => {
    // Clock skew or device-time drift can produce a row whose occurredAt
    // is slightly in the future. Old code returned "Today" via floor of a
    // negative diff; new code keeps that via the days <= 0 guard, so an
    // off-by-a-few-minutes timestamp still renders sanely.
    jest.useFakeTimers().setSystemTime(new Date(2026, 4, 3, 12, 0, 0));
    const slightlyFuture = new Date(2026, 4, 3, 12, 5, 0);
    expect(formatRelativeDate(slightlyFuture)).toBe('Today');
    jest.useRealTimers();
  });

  it('shows the date, not "Today", for a row on a later local day', () => {
    // Validation blocks future dates, but a corrupt or clock-skewed row
    // dated tomorrow must not claim to be from today.
    jest.useFakeTimers().setSystemTime(new Date(2026, 4, 3, 23, 0, 0));
    const tomorrow = new Date(2026, 4, 4, 0, 30, 0);
    expect(formatRelativeDate(tomorrow)).toBe(formatDate(tomorrow));
    jest.useRealTimers();
  });

  it('returns empty string for an invalid Date (defensive guard)', () => {
    // A row whose occurredAt was constructed from a corrupt timestamp
    // (e.g. `new Date(undefined)` or `new Date('not a date')`) would
    // previously fall through to formatDate and surface "Invalid Date"
    // verbatim in the dashboard / food detail / ExposureCard meta row.
    expect(formatRelativeDate(new Date('not a date'))).toBe('');
    expect(formatRelativeDate(new Date(NaN))).toBe('');
  });

  it('returns empty string when called with a non-Date value', () => {
    // Defensive check matches v0.5.96's CSV-export Date guard — the
    // shape of occurredAt at the boundary between SQLite's INTEGER
    // column and the React render tree isn't always a Date instance.
    expect(formatRelativeDate(undefined as unknown as Date)).toBe('');
    expect(formatRelativeDate(null as unknown as Date)).toBe('');
  });
});

describe('getStartOfDay', () => {
  it('sets time to midnight', () => {
    const date = new Date(2026, 2, 26, 14, 30, 45);
    const start = getStartOfDay(date);
    expect(start.getHours()).toBe(0);
    expect(start.getMinutes()).toBe(0);
    expect(start.getSeconds()).toBe(0);
    expect(start.getMilliseconds()).toBe(0);
  });

  it('preserves the date', () => {
    const date = new Date(2026, 2, 26, 14, 30);
    const start = getStartOfDay(date);
    expect(start.getDate()).toBe(26);
    expect(start.getMonth()).toBe(2);
    expect(start.getFullYear()).toBe(2026);
  });

  it('defaults to today', () => {
    const start = getStartOfDay();
    const now = new Date();
    expect(start.getDate()).toBe(now.getDate());
  });

  it('does not mutate the original date', () => {
    const date = new Date(2026, 2, 26, 14, 30);
    getStartOfDay(date);
    expect(date.getHours()).toBe(14);
  });

  // Defense-in-depth: parameter is typed `Date` so the type system blocks
  // most callers, but a Date can drift to invalid at runtime
  // (`new Date('not a date')`, `new Date(undefined)`, a Date constructed
  // from a SQLite INTEGER column whose value briefly read as null). The
  // unguarded `new Date(invalidDate)` returns another invalid Date,
  // setHours mutates it to NaN, and downstream `.getTime()` returns NaN
  // — which poisons formatRelativeDate's day-delta computation.
  it('falls back to today when given an invalid Date', () => {
    const before = Date.now();
    const start = getStartOfDay(new Date('not a date'));
    const after = Date.now();
    expect(Number.isNaN(start.getTime())).toBe(false);
    // Start-of-today should be on or before now and within the test window.
    expect(start.getTime()).toBeGreaterThanOrEqual(new Date(before).setHours(0, 0, 0, 0));
    expect(start.getTime()).toBeLessThanOrEqual(after);
    expect(start.getHours()).toBe(0);
  });

  it('falls back to today when given NaN-time Date', () => {
    const start = getStartOfDay(new Date(NaN));
    expect(Number.isNaN(start.getTime())).toBe(false);
    expect(start.getHours()).toBe(0);
    // Pin the fallback uses today's calendar date, not some other constant.
    const today = new Date();
    expect(start.getDate()).toBe(today.getDate());
    expect(start.getMonth()).toBe(today.getMonth());
    expect(start.getFullYear()).toBe(today.getFullYear());
  });
});

describe('isDisplayNameTaken', () => {
  it('matches the same name regardless of case, padding and inner spacing', () => {
    expect(isDisplayNameTaken(['Anne'], 'anne')).toBe(true);
    expect(isDisplayNameTaken(['Anne Marie'], '  ANNE   marie ')).toBe(true);
  });

  it('matches a precomposed and a decomposed spelling of the same name', () => {
    expect(isDisplayNameTaken(['Jos\u00e9'], 'Jose\u0301')).toBe(true);
  });

  it('tells apart names that derive the same local email part', () => {
    // Both derive "user" (non-ASCII is stripped) or "jos" — distinct people.
    expect(deriveLocalEmailPart('Мама')).toBe(deriveLocalEmailPart('Папа'));
    expect(isDisplayNameTaken(['Мама'], 'Папа')).toBe(false);
    expect(isDisplayNameTaken(['李'], '王')).toBe(false);
    expect(isDisplayNameTaken(['José'], 'Jos')).toBe(false);
  });

  it('is false for an empty family and ignores non-string entries', () => {
    expect(isDisplayNameTaken([], 'Anne')).toBe(false);
    expect(isDisplayNameTaken([null, undefined] as unknown as string[], 'Anne')).toBe(false);
  });
});

describe('deriveLocalEmailPart', () => {
  it('lowercases an alphanumeric name', () => {
    expect(deriveLocalEmailPart('Anne')).toBe('anne');
  });

  it('strips whitespace from a multi-word name', () => {
    expect(deriveLocalEmailPart('Anne Smith')).toBe('annesmith');
  });

  it('strips RFC-invalid local-part punctuation', () => {
    expect(deriveLocalEmailPart('Jon (Dad)!')).toBe('jondad');
  });

  it('strips emoji and other non-ASCII characters', () => {
    expect(deriveLocalEmailPart('Anne 👶')).toBe('anne');
  });

  it("preserves RFC-safe local-part characters: a-z, 0-9, '.', '+', '-'", () => {
    expect(deriveLocalEmailPart('jane.doe+filter-2')).toBe('jane.doe+filter-2');
  });

  it("falls back to 'user' when input contains only invalid characters", () => {
    expect(deriveLocalEmailPart('👶')).toBe('user');
  });

  it("falls back to 'user' on empty string", () => {
    expect(deriveLocalEmailPart('')).toBe('user');
  });

  it('collapses consecutive periods to a single period', () => {
    expect(deriveLocalEmailPart('Mr.. Anne')).toBe('mr.anne');
    expect(deriveLocalEmailPart('jane...doe')).toBe('jane.doe');
  });

  it('strips leading periods', () => {
    expect(deriveLocalEmailPart('.Anne')).toBe('anne');
    expect(deriveLocalEmailPart('...jane')).toBe('jane');
  });

  it('strips trailing periods', () => {
    expect(deriveLocalEmailPart('Anne.')).toBe('anne');
    expect(deriveLocalEmailPart('jane...')).toBe('jane');
  });

  it("falls back to 'user' on dot-only input", () => {
    expect(deriveLocalEmailPart('...')).toBe('user');
    expect(deriveLocalEmailPart('.')).toBe('user');
  });

  it('preserves periods in the middle of a name', () => {
    expect(deriveLocalEmailPart('jane.doe')).toBe('jane.doe');
  });

  // RFC 5321 § 4.5.3.1.1 caps the email local-part at 64 octets. The
  // upstream displayName schema currently caps at 50 chars so the cap is
  // not load-bearing today — but the helper is exported, and any future
  // caller (a longer schema, a CSV import, a sync layer) that bypasses
  // the schema cap would otherwise produce an RFC-invalid local-part.
  it('caps sanitized output at 64 characters per RFC 5321', () => {
    const result = deriveLocalEmailPart('a'.repeat(100));
    expect(result.length).toBe(64);
    expect(result).toBe('a'.repeat(64));
  });

  // Regression lock: the cap must apply AFTER sanitization. A 65-char
  // input where char 65 is a stripped character (e.g. emoji, '!', '(')
  // should produce a 64-char output, not a chopped-off invalid-char
  // boundary case. A future contributor moving the .slice() before the
  // sanitize chain would silently break this.
  it('applies the cap after sanitization, not before', () => {
    // 64 valid chars + 1 stripped char ('!') at the end. Pre-sanitize
    // length is 65; post-sanitize is 64; .slice(0, 64) is a no-op.
    const result = deriveLocalEmailPart('a'.repeat(64) + '!');
    expect(result.length).toBe(64);
    expect(result).toBe('a'.repeat(64));
  });

  it('falls back to "user" when displayName is null', () => {
    expect(deriveLocalEmailPart(null as unknown as string)).toBe('user');
  });

  it('falls back to "user" when displayName is undefined', () => {
    expect(deriveLocalEmailPart(undefined as unknown as string)).toBe('user');
  });

  it('falls back to "user" when displayName is a number', () => {
    expect(deriveLocalEmailPart(42 as unknown as string)).toBe('user');
  });

  it('falls back to "user" when displayName is an object', () => {
    expect(deriveLocalEmailPart({} as unknown as string)).toBe('user');
  });
});

describe('resolveCorrectedOccurredAt', () => {
  const NOW = new Date(2026, 8, 8, 14, 30, 0); // Sep 8 2026, 14:30 local
  const STORED = new Date(2026, 8, 5, 9, 15, 0); // Sep 5, 09:15

  it('keeps the stored instant for a blank draft or the day already stored', () => {
    for (const value of ['', undefined, null, '2026-09-05', 'garbage']) {
      expect(resolveCorrectedOccurredAt(value, STORED, NOW).getTime()).toBe(STORED.getTime());
    }
  });

  it('stores the real now, not midnight, when the draft names today', () => {
    expect(resolveCorrectedOccurredAt('2026-09-08', STORED, NOW).getTime()).toBe(NOW.getTime());
  });

  it('keeps a stored row from today unchanged when the draft is today', () => {
    const storedToday = new Date(2026, 8, 8, 7, 0, 0);
    expect(resolveCorrectedOccurredAt('2026-09-08', storedToday, NOW).getTime())
      .toBe(storedToday.getTime());
  });

  it('stores local midnight for any other past day', () => {
    expect(resolveCorrectedOccurredAt('2026-09-01', STORED, NOW).getTime())
      .toBe(new Date(2026, 8, 1).getTime());
  });
});

describe('resolveOccurredAt', () => {
  const NOW = new Date(2026, 8, 8, 14, 30, 0); // Sep 8 2026, 14:30 local

  it('falls back to now for blank, absent, and non-string input', () => {
    for (const value of ['', '   ', undefined, null, 42 as unknown as string, {} as unknown as string]) {
      expect(resolveOccurredAt(value, NOW).getTime()).toBe(NOW.getTime());
    }
  });

  it('falls back to now for a malformed date string', () => {
    for (const value of ['09/08/2026', 'yesterday', '2026-9-8', '2026-09-08T10:00:00Z']) {
      expect(resolveOccurredAt(value, NOW).getTime()).toBe(NOW.getTime());
    }
  });

  it('parses a backdated day at LOCAL midnight, not UTC', () => {
    // The load-bearing case. A UTC parse places a user west of Greenwich on
    // the previous calendar day, so the row lands outside the day they named
    // on every surface that buckets by getStartOfDay.
    const result = resolveOccurredAt('2026-09-05', NOW);
    expect(result.getFullYear()).toBe(2026);
    expect(result.getMonth()).toBe(8);
    expect(result.getDate()).toBe(5);
    expect(result.getHours()).toBe(0);
    expect(result.getMinutes()).toBe(0);
  });

  it('keeps the current time when the named day is today', () => {
    // Otherwise a row logged today would be stamped local midnight and sort
    // below every other exposure in the same day's history.
    expect(resolveOccurredAt('2026-09-08', NOW).getTime()).toBe(NOW.getTime());
  });

  it('falls back to now on a calendar rollover rather than silently shifting the day', () => {
    // new Date(2026, 1, 30) rolls forward to Mar 2 — recording an exposure on
    // a day the parent did not name is worse than ignoring the field.
    expect(resolveOccurredAt('2026-02-30', NOW).getTime()).toBe(NOW.getTime());
    expect(resolveOccurredAt('2026-13-01', NOW).getTime()).toBe(NOW.getTime());
  });

  it('accepts a leap day that really exists and rejects one that does not', () => {
    const leap = resolveOccurredAt('2024-02-29', NOW);
    expect(leap.getMonth()).toBe(1);
    expect(leap.getDate()).toBe(29);
    expect(resolveOccurredAt('2025-02-29', NOW).getTime()).toBe(NOW.getTime());
  });

  it('defaults `now` to the current time and survives an invalid one', () => {
    const before = Date.now();
    const fallback = resolveOccurredAt('').getTime();
    expect(fallback).toBeGreaterThanOrEqual(before);
    expect(fallback).toBeLessThanOrEqual(Date.now());
    expect(Number.isNaN(resolveOccurredAt('', new Date(NaN)).getTime())).toBe(false);
  });

  it('exposes a backdate bound that leaves room for a real logging backlog', () => {
    expect(MAX_BACKDATE_YEARS).toBeGreaterThanOrEqual(1);
  });
});

describe('toLocalDateInput', () => {
  it('renders a Date as its local calendar day, zero-padded', () => {
    expect(toLocalDateInput(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(toLocalDateInput(new Date(2026, 11, 31, 0, 0))).toBe('2026-12-31');
  });

  it('uses local getters, not UTC (round-trips through resolveOccurredAt)', () => {
    // A late-evening local timestamp is the previous/next UTC day in most
    // zones; the seeded string must name the day the parent actually sees.
    const stored = new Date(2026, 8, 10, 23, 30);
    const seeded = toLocalDateInput(stored);
    expect(seeded).toBe('2026-09-10');
    // Re-resolving the seeded value against the stored row is a true no-op.
    expect(resolveOccurredAt(seeded, stored).getTime()).toBe(stored.getTime());
  });

  it('accepts a numeric epoch and an ISO string', () => {
    const d = new Date(2026, 4, 7, 12, 0);
    expect(toLocalDateInput(d.getTime())).toBe('2026-05-07');
    expect(toLocalDateInput(d.toISOString())).toBe('2026-05-07');
  });

  it('returns an empty string for null, undefined, and unparseable input', () => {
    expect(toLocalDateInput(null)).toBe('');
    expect(toLocalDateInput(undefined)).toBe('');
    expect(toLocalDateInput(new Date(NaN))).toBe('');
    expect(toLocalDateInput('not a date')).toBe('');
  });
});

describe('ageInMonthsAt', () => {
  it('returns whole months at the given instant, accepting a Date or epoch ms', () => {
    expect(ageInMonthsAt('2024-10-20', new Date(2026, 3, 20))).toBe(18);
    expect(ageInMonthsAt('2024-10-20', new Date(2026, 3, 20).getTime())).toBe(18);
  });

  it('returns null, not NaN, for an unparseable instant', () => {
    // The contract is number | null; NaN would only be hidden downstream by
    // csvEscape's non-finite guard, not by this helper.
    expect(ageInMonthsAt('2024-10-20', new Date('invalid'))).toBeNull();
    expect(ageInMonthsAt('2024-10-20', NaN)).toBeNull();
  });

  it('returns null for an instant before the birth', () => {
    expect(ageInMonthsAt('2024-10-20', new Date(2024, 9, 19))).toBeNull();
  });
});

describe('formatChildAge', () => {
  const now = new Date(2026, 8, 18); // 18 Sep 2026, local

  it('returns null for an absent date of birth', () => {
    expect(formatChildAge(undefined, now)).toBeNull();
    expect(formatChildAge(null, now)).toBeNull();
    expect(formatChildAge('', now)).toBeNull();
    expect(formatChildAge('   ', now)).toBeNull();
  });

  it('returns null for a non-string or malformed date of birth', () => {
    // `childSchema.dateOfBirth` rejects these at the add path, but the column
    // has no format constraint, so a legacy or synced row can still carry one.
    expect(formatChildAge(42 as unknown as string, now)).toBeNull();
    expect(formatChildAge('12/05/2020', now)).toBeNull();
    expect(formatChildAge('yesterday', now)).toBeNull();
    expect(formatChildAge('2026-02-30', now)).toBeNull();
    expect(formatChildAge('2026-13-01', now)).toBeNull();
  });

  it('returns null for a date of birth in the future', () => {
    // Better to show nothing than "-2 months old".
    expect(formatChildAge('2027-01-01', now)).toBeNull();
  });

  it('describes a baby under a month old as a newborn', () => {
    expect(formatChildAge('2026-09-18', now)).toBe('Newborn');
    expect(formatChildAge('2026-09-01', now)).toBe('Newborn');
  });

  it('counts whole months for a baby under two', () => {
    expect(formatChildAge('2026-08-18', now)).toBe('1 month');
    expect(formatChildAge('2026-03-18', now)).toBe('6 months');
    expect(formatChildAge('2025-09-18', now)).toBe('12 months');
    expect(formatChildAge('2024-10-18', now)).toBe('23 months');
  });

  it('does not round a month up before the day of the month is reached', () => {
    // 17 Aug -> 18 Sep is a full month; 19 Aug -> 18 Sep is not.
    expect(formatChildAge('2026-08-19', now)).toBe('Newborn');
    expect(formatChildAge('2026-08-17', now)).toBe('1 month');
  });

  it('switches to years and months at two', () => {
    expect(formatChildAge('2024-09-18', now)).toBe('2y');
    expect(formatChildAge('2024-05-18', now)).toBe('2y 4m');
    expect(formatChildAge('2018-09-17', now)).toBe('8y');
    expect(formatChildAge('2018-07-18', now)).toBe('8y 2m');
  });
});

describe('ageInMonthsAt — end-of-month birthdays (v0.5.215)', () => {
  it('counts the month on the last day of a shorter month', () => {
    // Feb has no 31st, so Feb 28 is the day a Jan 31 baby turns one month.
    expect(ageInMonthsAt('2025-01-31', new Date(2025, 1, 28, 12))).toBe(1);
    expect(ageInMonthsAt('2025-03-31', new Date(2025, 3, 30, 12))).toBe(1);
  });

  it('still waits until that last day', () => {
    expect(ageInMonthsAt('2025-01-31', new Date(2025, 1, 27, 12))).toBe(0);
    expect(ageInMonthsAt('2025-03-31', new Date(2025, 3, 29, 12))).toBe(0);
  });

  it('turns a leap-day baby one year old on Feb 28', () => {
    expect(ageInMonthsAt('2024-02-29', new Date(2025, 1, 28, 12))).toBe(12);
    expect(ageInMonthsAt('2024-02-29', new Date(2025, 1, 27, 12))).toBe(11);
  });

  it('leaves the ordinary day-of-month rule alone in a long month', () => {
    expect(ageInMonthsAt('2025-01-31', new Date(2025, 2, 30, 12))).toBe(1);
    expect(ageInMonthsAt('2025-01-31', new Date(2025, 2, 31, 12))).toBe(2);
  });
});

describe('isBeforeDateOfBirth', () => {
  it('is true only for a day strictly before the birth date', () => {
    expect(isBeforeDateOfBirth('2024-10-19', '2024-10-20')).toBe(true);
    expect(isBeforeDateOfBirth('2023-12-31', '2024-01-01')).toBe(true);
    expect(isBeforeDateOfBirth('2024-10-20', '2024-10-20')).toBe(false);
    expect(isBeforeDateOfBirth('2024-10-21', '2024-10-20')).toBe(false);
  });

  it('tolerates padding on the stored date of birth', () => {
    expect(isBeforeDateOfBirth('2024-10-19', ' 2024-10-20 ')).toBe(true);
  });

  it('is false when either date is absent or malformed, so it never blocks a Save on bad data', () => {
    expect(isBeforeDateOfBirth(undefined, '2024-10-20')).toBe(false);
    expect(isBeforeDateOfBirth('', '2024-10-20')).toBe(false);
    expect(isBeforeDateOfBirth('2024-10-19', null)).toBe(false);
    expect(isBeforeDateOfBirth('2024-10-19', undefined)).toBe(false);
    expect(isBeforeDateOfBirth('2024-10-19', '20/10/2024')).toBe(false);
    expect(isBeforeDateOfBirth('2024-1-9', '2024-10-20')).toBe(false);
  });
});
