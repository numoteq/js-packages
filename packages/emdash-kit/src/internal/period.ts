/**
 * The same day some calendar months earlier, as `YYYY-MM-DD` in UTC; the last day of a month that
 * has no such day. Every stored time of an earlier day sorts before it, whether SQLite wrote it
 * (`2024-12-24 10:00:00`) or JavaScript did (`2024-12-24T10:00:00.000Z`), and no later one does.
 */
export function monthsBefore(now: Date, months: number): string {
	const date = new Date(now);
	date.setUTCMonth(date.getUTCMonth() - months);
	// 31 March minus one month is 31 February, which JavaScript reads as 3 March.
	if (date.getUTCDate() !== now.getUTCDate()) date.setUTCDate(0);
	return date.toISOString().slice(0, 10);
}
