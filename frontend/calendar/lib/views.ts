/** The ways to look at the calendar, in the order the picker shows them. */
export const VIEWS = ['year', 'month', 'week', '3day', 'day', 'agenda'] as const
export type View = (typeof VIEWS)[number]

export const VIEW_LABELS: Record<View, string> = {
  'year': 'Year',
  'month': 'Month',
  'week': 'Week',
  '3day': '3 days',
  'day': 'Day',
  'agenda': 'Agenda',
}
