/** サーバー（UTC）とブラウザで年明けの表示がずれないよう、日本時間の年に揃える。 */
export function japanCalendarYear(at: Date = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", year: "numeric" }).format(at),
  );
}
