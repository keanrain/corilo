import { createPlugin } from "@fullcalendar/core/index.js";
import { NamedTimeZoneImpl } from "@fullcalendar/core/internal.js";
import { Temporal } from "./planner-dates.mjs";

// Named time zones for FullCalendar on top of the Temporal polyfill the
// planner already ships, replacing @fullcalendar/luxon3 (and luxon).
//
// Wall-time resolution is a port of luxon's fixOffset, so calendar views are
// unchanged: a wall time inside a DST gap moves forward (post-gap offset); an
// ambiguous wall time in a DST overlap resolves to whichever of its two
// offsets is the zone's offset right now (luxon seeds its guess with the
// current offset), so it is the earlier/DST reading while the zone is on DST
// and the later/standard reading otherwise. Offsets are in minutes.
const MIN = 60000;

export class TemporalNamedTimeZone extends NamedTimeZoneImpl {
  offsetAt(ms) {
    return Temporal.Instant.fromEpochMilliseconds(ms)
      .toZonedDateTimeISO(this.timeZoneName).offsetNanoseconds / 6e10;
  }

  offsetForArray(a) {
    const d = new Date(0);
    d.setUTCFullYear(a[0], a[1], a[2]);
    d.setUTCHours(a[3], a[4], a[5], a[6]);
    const local = d.getTime();
    const o = this.offsetAt(Date.now());
    let guess = local - o * MIN;
    const o2 = this.offsetAt(guess);
    if (o2 === o) return o;
    guess -= (o2 - o) * MIN;
    const o3 = this.offsetAt(guess);
    if (o2 === o3) return o2;
    // Gap: the offset changed but the wall time does not exist; use the later offset.
    return this.offsetAt(local - Math.min(o2, o3) * MIN);
  }

  timestampToArray(ms) {
    const z = Temporal.Instant.fromEpochMilliseconds(ms)
      .toZonedDateTimeISO(this.timeZoneName);
    return [z.year, z.month - 1, z.day, z.hour, z.minute, z.second, z.millisecond];
  }
}

export default createPlugin({
  name: "corilo-temporal-timezone",
  namedTimeZonedImpl: TemporalNamedTimeZone,
});
