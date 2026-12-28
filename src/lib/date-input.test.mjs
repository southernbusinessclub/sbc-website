// node src/lib/date-input.test.mjs
import assert from "node:assert/strict";
import { formatTyped, isoToTyped, typedToIso } from "./date-input.ts";

// Typing builds MM/DD/YYYY, slashes included, digits only.
assert.equal(formatTyped(""), "");
assert.equal(formatTyped("0"), "0");
assert.equal(formatTyped("03"), "03");
assert.equal(formatTyped("031"), "03/1");
assert.equal(formatTyped("0312"), "03/12");
assert.equal(formatTyped("03122"), "03/12/2");
assert.equal(formatTyped("03122027"), "03/12/2027");
assert.equal(formatTyped("03/12/2027"), "03/12/2027");
assert.equal(formatTyped("03-12-2027"), "03/12/2027");
assert.equal(formatTyped("031220279"), "03/12/2027"); // extra digits dropped
assert.equal(formatTyped("ab03cd"), "03");
// Backspacing over a slash then typing still lands in the right place.
assert.equal(formatTyped("03/1"), "03/1");
assert.equal(formatTyped("03/"), "03");

// Only complete, real dates convert.
assert.equal(typedToIso("03/12/2027"), "2027-03-12");
assert.equal(typedToIso("02/29/2028"), "2028-02-29"); // leap year
assert.equal(typedToIso("02/29/2027"), null);
assert.equal(typedToIso("02/30/2027"), null);
assert.equal(typedToIso("13/01/2027"), null);
assert.equal(typedToIso("00/10/2027"), null);
assert.equal(typedToIso("12/00/2027"), null);
assert.equal(typedToIso("12/31/1999"), null);
assert.equal(typedToIso("03/12/27"), null);
assert.equal(typedToIso(""), null);

// Saved dates display with slashes; empty stays empty.
assert.equal(isoToTyped("2027-03-21"), "03/21/2027");
assert.equal(isoToTyped(""), "");
assert.equal(typedToIso(isoToTyped("2026-12-27")), "2026-12-27");

console.log("date-input: all checks passed");
