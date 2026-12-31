// A failed feed isn't evidence that every employer in the state disappeared.
// Carry over only complete, absent states, never blend two rolling windows.
interface PreviousState {
  code: string;
  agency: string;
  pageUrl: string;
  datasetUrl: string;
  noticeCount: number;
  carriedFrom?: string;
}

export function missingStateSnapshots<T extends { state: string; employer: string; employees: number }>(
  live: readonly T[],
  previous: { generatedAt: string; states: PreviousState[]; notices: T[] }
) {
  const present = new Set(live.map(n => n.state));
  return previous.states.filter(s => !present.has(s.code)).map(s => {
    const rows = previous.notices.filter(n => n.state === s.code);
    const carriedFrom = s.carriedFrom ?? previous.generatedAt;
    if (!/^[A-Z]{2}$/.test(s.code) || !Number.isFinite(Date.parse(carriedFrom)) ||
        !rows.length || rows.length !== s.noticeCount ||
        rows.some(n => !n.employer?.trim() || !Number.isSafeInteger(n.employees) || n.employees < 0)) {
      throw new Error(`Incomplete previous WARN snapshot: ${s.code}`);
    }
    return { code: s.code, rows, meta: { agency: s.agency, pageUrl: s.pageUrl, datasetUrl: s.datasetUrl, carriedFrom } };
  });
}
