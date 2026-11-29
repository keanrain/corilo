import test from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "../client/planner-dates.mjs";
import plugin, { TemporalNamedTimeZone } from "../client/planner-fc-timezone.mjs";

const ZONES = ["Asia/Shanghai", "America/New_York", "Europe/London", "Australia/Lord_Howe", "UTC"];
const arr = (s) => { // "2026-03-08T02:30:00" -> FC array
  const d = new Date(s + "Z");
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()];
};
const realNow = Date.now;
const at = (iso, fn) => { Date.now = () => Date.parse(iso); try { return fn(); } finally { Date.now = realNow; } };
const off = (zone, s) => new TemporalNamedTimeZone(zone).offsetForArray(arr(s));
const back = (zone, ms) => new TemporalNamedTimeZone(zone).timestampToArray(ms);

test("registers as a named time zone plugin", () => {
  assert.ok(plugin.namedTimeZonedImpl === TemporalNamedTimeZone);
});

test("fixed zones", () => {
  assert.equal(off("Asia/Shanghai", "2026-07-01T12:00:00"), 480);
  assert.equal(off("UTC", "2026-07-01T12:00:00"), 0);
});

const SUMMER = "2026-07-15T00:00:00Z";
const WINTER = "2026-01-15T00:00:00Z";

test("New York spring-forward gap moves forward (post-gap offset), any season", () => {
  for (const now of [SUMMER, WINTER]) at(now, () => {
    assert.equal(off("America/New_York", "2026-03-08T01:59:59"), -300);
    assert.equal(off("America/New_York", "2026-03-08T02:00:00"), -240);
    assert.equal(off("America/New_York", "2026-03-08T02:30:00"), -240);
    assert.equal(off("America/New_York", "2026-03-08T03:00:00"), -240);
  });
});

test("New York fall-back overlap follows luxon: the zone's current offset wins", () => {
  at(SUMMER, () => {
    assert.equal(off("America/New_York", "2026-11-01T00:59:59"), -240);
    assert.equal(off("America/New_York", "2026-11-01T01:30:00"), -240);
    assert.equal(off("America/New_York", "2026-11-01T02:00:00"), -300);
  });
  at(WINTER, () => {
    assert.equal(off("America/New_York", "2026-11-01T01:00:00"), -300);
    assert.equal(off("America/New_York", "2026-11-01T01:30:00"), -300);
    assert.equal(off("America/New_York", "2026-11-01T00:59:59"), -240);
  });
});

test("London transitions", () => {
  at(SUMMER, () => {
    assert.equal(off("Europe/London", "2026-03-29T01:30:00"), 60); // gap -> BST
    assert.equal(off("Europe/London", "2026-10-25T01:30:00"), 60); // overlap, now BST
    assert.equal(off("Europe/London", "2026-10-25T02:00:00"), 0);
  });
  at(WINTER, () => {
    assert.equal(off("Europe/London", "2026-03-29T01:30:00"), 60);
    assert.equal(off("Europe/London", "2026-10-25T01:30:00"), 0); // overlap, now GMT
  });
});

test("Lord Howe 30-minute DST", () => {
  at(SUMMER, () => { // southern winter: +10:30 now
    assert.equal(off("Australia/Lord_Howe", "2026-04-05T01:45:00"), 630);
    assert.equal(off("Australia/Lord_Howe", "2026-04-05T02:00:00"), 630);
    assert.equal(off("Australia/Lord_Howe", "2026-10-04T01:59:59"), 630);
    assert.equal(off("Australia/Lord_Howe", "2026-10-04T02:15:00"), 660); // gap
    assert.equal(off("Australia/Lord_Howe", "2026-10-04T02:30:00"), 660);
  });
  at(WINTER, () => { // southern summer: +11 now
    assert.equal(off("Australia/Lord_Howe", "2026-04-05T01:45:00"), 660); // overlap
    assert.equal(off("Australia/Lord_Howe", "2026-04-05T00:00:00"), 660);
  });
});

test("every 2 hours of 2026 agrees with Temporal outside overlaps/gaps", () => {
  at(SUMMER, () => {
    for (const zone of ZONES) {
      const tz = new TemporalNamedTimeZone(zone);
      for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2027, 0, 1); ms += 120 * 60000) {
        const z = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);
        const a = tz.timestampToArray(ms);
        assert.deepEqual(a, [z.year, z.month - 1, z.day, z.hour, z.minute, z.second, z.millisecond]);
        const wall = z.toPlainDateTime();
        const early = wall.toZonedDateTime(zone, { disambiguation: "earlier" });
        const late = wall.toZonedDateTime(zone, { disambiguation: "later" });
        const o = tz.offsetForArray(a);
        // gap: both agree on the post-gap offset; overlap: one of the two
        assert.ok(o === early.offsetNanoseconds / 6e10 || o === late.offsetNanoseconds / 6e10);
        if (early.epochMilliseconds === late.epochMilliseconds) assert.equal(o, z.offsetNanoseconds / 6e10);
      }
    }
  });
});
