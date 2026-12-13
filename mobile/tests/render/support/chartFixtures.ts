import type { CategoryTrend } from '../../../src/lib/types';

export const chartCategories = [
  { categoryId: 10, categoryName: 'Stock', total: 750.25 },
  { categoryId: 11, categoryName: 'Rent', total: 250.75 },
];
export const chartTrends: CategoryTrend[] = [
  { categoryId: 10, categoryName: 'Stock', current: 750.25, previous: 500.75, change: 750.25 - 500.75, direction: 'up', percentChange: 49.83, recordCount: 4 },
  { categoryId: 11, categoryName: 'Rent', current: 250.75, previous: 300.25, change: 250.75 - 300.25, direction: 'down', percentChange: -16.49, recordCount: 2 },
];
export const chartDays = [
  { date: '2026-10-01', total: 150.25, count: 1 },
  { date: '2026-10-02', total: 0, count: 0 },
  { date: '2026-10-03', total: 500.5, count: 2 },
];
export const chartCashflow = [
  { date: '2026-10-01', sales: 1000.25, expenses: 250.75 },
  { date: '2026-10-02', sales: 0, expenses: 100.05 },
  { date: '2026-10-03', sales: 2250.75, expenses: 400.25 },
];
export const chartCumulative = [
  { date: '2026-10-01', sales: 0, target: 100.05, estimated: false },
  { date: '2026-10-02', sales: 300.25, target: 200.1, estimated: false },
  { date: '2026-10-03', sales: null, target: 350.5, estimated: true },
];
