/* What you use: sections viewed, time spent and controls clicked. */
export const uiUsageEn = {
  title: 'What you use',
  subtitle: (days: number, events: number) => `Last ${days} days · ${events} events recorded on this Mac only.`,
  actor: { owner: 'You', tester: 'Simulated users' },
  sections: 'Time per section',
  controls: 'Most clicked',
  pages: 'Pages read',
  unused: 'Not opened',
  none: 'Nothing recorded yet. Use the Board for a while.',
  views: (n: number) => `${n} view${n === 1 ? '' : 's'}`,
  clicks: (n: number) => `${n} click${n === 1 ? '' : 's'}`,
  minutes: (ms: number) => ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`,
};
