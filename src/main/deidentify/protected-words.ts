/*
 * Words the sound key never hides (review round 13, S1): test and instrument names and their authors, weekdays and months in
 * English, Spanish, French, Haitian Creole and Portuguese, US states, Florida and Caribbean places, and clinical words. A word
 * here that only sounds like a sheet name ("Wechsler" for a Dr. Wexler, "Jeudi" for a Ms. Jeudy, "Carolina" for a Karolina) is
 * listed for review, never hidden; the sheet's own names, written as the sheet writes them, are still hidden by the name readers.
 * Folded: lowercase, no accents.
 */

const INSTRUMENTS = `
wechsler wppsi wisc wais kaufman kabc ktea beery buktenica bayley conners mullen leiter brigance peabody vineland woodcock johnson
stanford binet battelle carolina achenbach gilliam reynolds kamphaus sparrow cicchetti balla rutter schopler sundberg partington
ablls mapp afls dixon denver squires bricker gesell griffiths bracken boehm celf wiig semel secord zimmerman goldman fristoe ppvt
rossetti robins barton parham ecker bruininks oseretsky sattler durand crimmins iwata hanley skinner lovaas heward heron matson
basc vbmapp ados adir cars gars mchat qabf scales scale assessment inventory profile checklist battery
`;
const CALENDAR = `
monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december
lunes martes miercoles jueves viernes sabado domingo enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre
lundi mardi mercredi jeudi vendredi samedi dimanche janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre
lendi madi mekredi jedi vandredi samdi dimanch janvye fevriye mas jen jiye out septanm oktob novanm desanm
segunda terca quarta quinta sexta janeiro fevereiro marco maio junho julho setembro outubro novembro dezembro
`;
const PLACES = `
alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas
kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada hampshire jersey mexico
york dakota ohio oklahoma oregon pennsylvania rhode island tennessee texas utah vermont virginia washington wisconsin wyoming
miami hialeah homestead doral orlando tampa jacksonville tallahassee gainesville naples sarasota broward dade lauderdale hollywood
pembroke miramar hallandale aventura gables kissimmee ocala
haiti cuba havana habana domingo dominicana puerto rico jamaica kingston bahamas nassau venezuela caracas colombia bogota guatemala
honduras nicaragua salvador panama peru ecuador brasil brazil jacmel gonaives haitien jeremie cayes petionville delmas carrefour cibao
carolina denver kingston leogane boston paris marseille montreal toronto madrid lisboa santiago coral lakes
`;
const TIME_UNITS = `
days weeks months years hours minutes seconds sessions dias semanas meses anos horas minutos sesiones jou semen mwa ane
`;
const TABLE_WORDS = `
score scores grade grades room scaled standard total totals item items rating ratings raw percentile domain subdomain subtest composite
`;
const PEOPLE_WORDS = `
client clients patient student students parent parents teacher teachers caregiver caregivers mother father guardian guardians sibling
`;
const CLINICAL = `
behavior behaviour behavioral therapy therapist autism autistic speech language occupational physical analysis analyst assessment
reinforcement extinction intervention evaluation diagnosis disorder spectrum medicaid intelligence vocabulary communication adaptive
`;

const CALENDAR_WORDS = new Set(CALENDAR.split(/\s+/u).filter(Boolean));
/** A weekday or a month, in one of the five languages: a sheet name that is one is a common-word name (review round 14, S3). */
export function isCalendarWord(folded: string): boolean {
  return CALENDAR_WORDS.has(folded);
}

const PROTECTED = new Set([INSTRUMENTS, CALENDAR, PLACES, CLINICAL, TIME_UNITS, TABLE_WORDS, PEOPLE_WORDS].join(" ").split(/\s+/u).filter(Boolean));

/** Instruments by their acronym: a citation next to one is of the instrument's authors ("CBCL (Achenbach & Rescorla)"). */
const INSTRUMENT_ACRONYMS = new Set(
  `wppsi wisc wais kabc ktea ppvt basc vbmapp ados adir cars gars mchat qabf ablls cbcl aseba asq peak esdm pdms srs vmi fast celf
  bayley vineland afls efl essentials sib srs abas pls gfta dayc bdi brief conners vabs
  asrs ctrf trf spm pddbi briefp scq sdq cdi eowpvt rowpvt kbit`.split(/\s+/u),
);
export function isInstrumentAcronym(folded: string): boolean {
  return INSTRUMENT_ACRONYMS.has(folded);
}

/** Whether a folded word is a term the sound key never hides. */
export function isProtectedTerm(folded: string): boolean {
  return PROTECTED.has(folded);
}

/** US states and countries: a word that names one after a capitalized word and a comma is that place ("Atlanta, Georgia"). */
const STATES_COUNTRIES = new Set(
  `alabama alaska arizona arkansas california colorado connecticut delaware florida georgia hawaii idaho illinois indiana iowa kansas
  kentucky louisiana maine maryland massachusetts michigan minnesota mississippi missouri montana nebraska nevada oklahoma oregon
  pennsylvania tennessee texas utah vermont virginia washington wisconsin wyoming carolina dakota haiti cuba jamaica bahamas venezuela
  colombia guatemala honduras nicaragua salvador panama peru ecuador brasil brazil dominicana france spain mexico canada`.split(/\s+/u),
);
export function isStateOrCountry(folded: string): boolean {
  return STATES_COUNTRIES.has(folded);
}

/** Florida and Caribbean places, US states: a multi-word city's word that is itself a place is never hidden alone ("Miami"). */
const PLACE_WORDS = new Set(PLACES.split(/\s+/u).filter(Boolean));
export function isKnownPlace(folded: string): boolean {
  return PLACE_WORDS.has(folded);
}
