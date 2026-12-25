export type WeightDay = { date: string; kilograms: number };

// Upper bounds are exclusive and apply to the index rounded to one decimal, as in the WHO table.
const statuses = [
  { below: 18.5, label: 'Недостаточная масса', color: '#b5bd3c' },
  { below: 25, label: 'Нормальная масса', color: '#4ea866' },
  { below: 30, label: 'Избыточная масса', color: '#efb92f' },
  { below: 35, label: 'Ожирение I степени', color: '#ee9236' },
  { below: 40, label: 'Ожирение II степени', color: '#de6a26' },
  { below: Infinity, label: 'Ожирение III степени', color: '#cf4037' },
];

export function bodyMassIndex(kilograms: number, height: number) {
  const value = Math.round(kilograms / (height / 100) ** 2 * 10) / 10;
  const { label, color } = statuses.find(status => value < status.below)!;
  return { value, label, color };
}
