// Units for result columns, only where the column's own definition states one.
//
// Source: the US Census TIGER/Line Shapefiles technical documentation defines
// ALAND and AWATER as land and water area in square metres. Matching is by the
// exact column name as returned (case-insensitive); an alias or a derived
// column (e.g. sum(aland) AS total) gets no unit, because nothing states one.
const UNITS: Record<string, string> = {
  aland: "m²",
  awater: "m²",
};

export function unitOf(column: string): string | null {
  return UNITS[column.trim().toLowerCase()] ?? null;
}

export const UNIT_SOURCE = "TIGER/Line field definitions";
