/*
 * Numbers written in words, English and Spanish, folded (lowercase, no accents), for a sheet's
 * house number and street number (review round 10, M16): "nine thousand one hundred thirty-five",
 * "nueve mil ciento treinta y cinco", "one hundred twelfth". Each returns a regex source whose words
 * may stand apart by spaces, hyphens or "and"/"y".
 */

const EN_ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const EN_ORDINAL: Record<string, string> = {
  one: "first", two: "second", three: "third", four: "fourth", five: "fifth", six: "sixth", seven: "seventh", eight: "eighth", nine: "ninth", ten: "tenth",
  eleven: "eleventh", twelve: "twelfth", thirteen: "thirteenth", fourteen: "fourteenth", fifteen: "fifteenth", sixteen: "sixteenth", seventeen: "seventeenth",
  eighteen: "eighteenth", nineteen: "nineteenth", twenty: "twentieth", thirty: "thirtieth", forty: "fortieth", fifty: "fiftieth", sixty: "sixtieth",
  seventy: "seventieth", eighty: "eightieth", ninety: "ninetieth", hundred: "hundredth", thousand: "thousandth",
};

function englishWords(n: number): string[] {
  if (n < 20) return [EN_ONES[n]];
  if (n < 100) return n % 10 === 0 ? [EN_TENS[n / 10]] : [EN_TENS[Math.floor(n / 10)], EN_ONES[n % 10]];
  if (n < 1000) return [EN_ONES[Math.floor(n / 100)], "hundred", ...(n % 100 ? englishWords(n % 100) : [])];
  if (n < 100_000) return [...englishWords(Math.floor(n / 1000)), "thousand", ...(n % 1000 ? englishWords(n % 1000) : [])];
  return [];
}

const ES_ONES = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece", "catorce", "quince", "dieciseis", "diecisiete", "dieciocho", "diecinueve", "veinte", "veintiuno", "veintidos", "veintitres", "veinticuatro", "veinticinco", "veintiseis", "veintisiete", "veintiocho", "veintinueve"];
const ES_TENS = ["", "", "", "treinta", "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa"];
const ES_HUNDREDS = ["", "ciento", "doscientos", "trescientos", "cuatrocientos", "quinientos", "seiscientos", "setecientos", "ochocientos", "novecientos"];

function spanishWords(n: number): string[] {
  if (n < 30) return [ES_ONES[n]];
  if (n < 100) return n % 10 === 0 ? [ES_TENS[n / 10]] : [ES_TENS[Math.floor(n / 10)], "y", ES_ONES[n % 10]];
  if (n === 100) return ["cien"];
  if (n < 1000) return [ES_HUNDREDS[Math.floor(n / 100)], ...(n % 100 ? spanishWords(n % 100) : [])];
  if (n < 100_000) return [...(n < 2000 ? [] : spanishWords(Math.floor(n / 1000))), "mil", ...(n % 1000 ? spanishWords(n % 1000) : [])];
  return [];
}

const GAP = "(?:[ \\t]+|[ \\t]*-[ \\t]*)(?:(?:and|y)[ \\t]+)?";

/** The number in words, English or Spanish, as a regex source (cardinal); null for numbers it does not spell. */
export function numberInWords(n: number): string | null {
  const en = englishWords(n);
  const es = spanishWords(n);
  const forms = [en, es].filter((w) => w.length > 0).map((w) => w.filter((x) => x !== "y").join(GAP));
  return forms.length ? `(?:${forms.join("|")})` : null;
}

/** The number as an English ordinal in words ("one hundred twelfth", "forty-seventh"), as a regex source. */
export function ordinalInWords(n: number): string | null {
  const words = englishWords(n);
  if (!words.length) return null;
  const last = words.at(-1)!;
  return [...words.slice(0, -1), EN_ORDINAL[last] ?? last].join(GAP);
}
