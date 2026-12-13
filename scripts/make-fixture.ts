/**
 * Generates data/demo-routes.xlsx — a SYNTHETIC file with the same structure as the client's
 * routes.xlsx (sheets per region, same header, junk rows, number/string days, nbsp).
 * Used for tests and for trying the demo before the real export is available.
 */
import ExcelJS from "exceljs";
import path from "node:path";

const HEADER = ["მენეჯერი", "პარტნიორი.ქსელი (Клиенты)", "შეთანხმება.კლიენტი", "მისამართი", "თანხა", "დღე"];
const CHAINS = ["მაღაზია", "მაღაზია", "მაღაზია", "მაგნიტი", "ავერსი", "გვირილა", "ნიკორა", "ორი ნაბიჯი", "სპარი", "მაღაზია"];
const STREETS = ["ჯავახეთის", "ქალაუბნის", "კახეთის გზატკეცილი", "ვარკეთილის III მასივი", "ჭავჭავაძის", "რუსთაველის", "აღმაშენებლის", "გორგასლის", "წერეთლის", "თამარ მეფის"];
const DAYS: Array<string | number> = [1, 2, 3, 4, 5, "5,1", "3,4", "1,4", 2, "2,5"];

interface SheetSpec { name: string; routes: string[]; rows: number }
const SHEETS: SheetSpec[] = [
  { name: "121 ვარკეთილი 1", routes: ["121 ვარკეთილი 1"], rows: 40 },
  { name: "122 ვარკეთილი 2", routes: ["122 ვარკეთილი 2"], rows: 30 },
  { name: "213 თელავი", routes: ["213 თელავი", "005-MARLIN-დუშეთი"], rows: 36 },
  { name: "503 - აჭარა - ბათუმი", routes: ["503 - აჭარა - ბათუმი"], rows: 30 },
];

export async function buildFixture(file: string): Promise<void> {
  const wb = new ExcelJS.Workbook();
  let n = 0;
  let shared: [string, string, string] | null = null;
  for (const spec of SHEETS) {
    const ws = wb.addWorksheet(spec.name);
    ws.addRow(HEADER);
    let sum = 0;
    for (let i = 0; i < spec.rows; i++) {
      n++;
      const route = spec.routes[i % spec.routes.length]!;
      const chain = CHAINS[n % CHAINS.length]!;
      const street = `${STREETS[n % STREETS.length]} ${10 + (n % 60)}`;
      const name = chain === "მაღაზია" ? `ი/მ ტესტ მაღაზია ${n}` : `${chain} ფილიალი ${n} (${street})`;
      const amount = 50 + ((n * 37) % 900);
      sum += amount;
      const day = DAYS[n % DAYS.length]!;
      // Sprinkle the real-world mess: nbsp, double spaces, days as numbers vs strings.
      if (!shared && chain !== "მაღაზია") shared = [chain, name, street];
      const messyName = n % 7 === 0 ? name.replace(" ", "  ") : name;
      ws.addRow([route, chain, messyName, n % 5 === 0 ? ` ${street} ` : street, amount, n % 9 === 0 ? String(day) : day]);
      if (i % 13 === 12) ws.addRow([null, null, null, null, sum]); // amount-only junk row
    }
    ws.addRow(["ჯამი", null, null, null, sum]);
    ws.addRow([]);
  }
  // The same shop served by two routes on different days → one shop, many stops.
  // Written with different spacing/case on purpose: the shop key must still match.
  const [chain, name, street] = shared!;
  wb.getWorksheet("122 ვარკეთილი 2")!.addRow(["122 ვარკეთილი 2", ` ${chain}`, name.replace(" ", "\u00a0\u00a0").toUpperCase(), `${street}  `, 300, 3]);
  await wb.xlsx.writeFile(file);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const out = path.resolve(process.argv[2] ?? "data/demo-routes.xlsx");
  await buildFixture(out);
  console.log("Wrote", out);
}
