// Arrival order is significant. B stalls while A moves ahead.
export const demo = [
  { id: 'c1', partition: 'A', time: 4 },
  { id: 'c2', partition: 'B', time: 7 },
  { id: 'c3', partition: 'A', time: 16 },
  { id: 'c2', partition: 'B', time: 7 },
  { id: 'c4', partition: 'B', time: 14 },
  { id: 'c5', partition: 'A', time: 6 },
  { id: 'c6', partition: 'A', time: 22 },
  { type: 'tick', partition: 'B', time: 20 },
  { id: 'c7', partition: 'A', time: 8 },
  { id: 'c8', partition: 'B', time: 24 },
  { id: 'c9', partition: 'B', time: 19 },
  { type: 'tick', partition: 'A', time: 30 },
  { type: 'tick', partition: 'B', time: 40 },
  { type: 'tick', partition: 'A', time: 40 },
];
