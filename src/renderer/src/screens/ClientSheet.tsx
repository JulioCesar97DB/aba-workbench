import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FailedSave } from "../../../shared/sources.ts";
import { fullNameOf, MAX_SHEET_LIST, MAX_SHEET_PEOPLE, MAX_SHEET_VALUE_LENGTH, type ClientSheet, type PersonGroupKey } from "../../../shared/client-sheet.ts";
import { useAutosave, useKeptText } from "../autosave.tsx";
import { retry, useFailedSaveList } from "../case-saves.tsx";
import { casePath, stepTitle } from "../case-steps.tsx";
import { Button } from "../components/Button.tsx";
import { Icon } from "../components/Icon.tsx";
import { ButtonLink } from "../components/Link.tsx";
import { TwoWays } from "../components/TwoWays.tsx";
import { dateOfBirthProblem, emptyAddress, emptyPerson, formOf, listProblem, setDateOfBirth, sheetText, type AddressForm, type ListField, type PersonForm, type SheetForm } from "../client-sheet-form.ts";
import { useOpenedCase, useSetCaseSources } from "../open-case.tsx";
import { StepHeader } from "../shell/PageHeader.tsx";
import { WorkArea } from "../shell/WorkArea.tsx";
import { dateFieldOrder } from "../format.ts";
import { useDocumentsEyebrow } from "./Sources.tsx";

/*
 * The client sheet (T9, PR 2): #/cases/<id>/sources/client, under Documentos. What she types
 * for the app to hide before anything about the case reaches the AI, in the
 * de-identification core's fields (src/main/deidentify/sheet.ts): the client's names and
 * date of birth, caregivers, family and professionals, addresses, schools, phones, emails,
 * IDs and anything else. Nothing is required.
 *
 * The whole sheet is saved as she types (autosave.tsx), through the main process's failed
 * saves, so a save the disk refuses is kept with "Try again" and comes back in the form after
 * a reload. It holds real client data: it is read only on this screen and on the Documentos
 * card, and stays in the case's file on her disk. No request uses it until the wiring (PR 4).
 */

export const isClientSheetOf = (caseId: string) => (item: FailedSave) => item.about === "client-sheet" && item.caseId === caseId;

/** Most characters in one part of an address: the parts joined stay within one sheet value. */
const ADDRESS_PART_LENGTH = 56;

type Loaded = { status: "loading" } | { status: "loaded"; sheet: ClientSheet } | { status: "failed" };

export function ClientSheetScreen() {
  const { t } = useTranslation();
  const caseId = useOpenedCase().id;
  const eyebrow = useDocumentsEyebrow();
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });

  useEffect(() => {
    let current = true;
    window.aba.readClientSheet(caseId).then(
      (result) => {
        if (current) setLoaded(result.outcome === "read" ? { status: "loaded", sheet: result.sheet } : { status: "failed" });
      },
      () => {
        if (current) setLoaded({ status: "failed" });
      },
    );
    return () => {
      current = false;
    };
  }, [caseId]);

  const header = (status?: ReactNode) => (
    <StepHeader
      eyebrow={`${eyebrow} · ${stepTitle(t, "sources")}`}
      title={t("clientSheet.title")}
      status={status}
      secondary={<ButtonLink to={casePath(caseId, "sources")}>{t("sources.backToSources")}</ButtonLink>}
    />
  );

  if (loaded.status !== "loaded") {
    return (
      <WorkArea header={header()}>
        <p role={loaded.status === "loading" ? "status" : "alert"} className="text-md">
          {loaded.status === "loading" ? t("clientSheet.loading") : t("clientSheet.loadFailed")}
        </p>
      </WorkArea>
    );
  }
  return <SheetEditor caseId={caseId} sheet={loaded.sheet} header={header} />;
}

function SheetEditor({ caseId, sheet, header }: { caseId: string; sheet: ClientSheet; header: (status?: ReactNode) => ReactNode }) {
  const { t } = useTranslation();
  const setSources = useSetCaseSources();
  const [form, setFormState] = useState<SheetForm>(() => formOf(sheet));
  // The form as last changed, so two changes before a render build on each other.
  const formRef = useRef(form);
  const box = useAutosave({
    caseId,
    initial: useMemo(() => JSON.stringify(sheet), [sheet]),
    save: async (text) => (await window.aba.saveClientSheet(caseId, text)).outcome === "saved",
  });
  const isMine = useMemo(() => isClientSheetOf(caseId), [caseId]);
  // A sheet she typed that could not be saved comes back in the form after a reload (as notes do).
  const ready = useKeptText(
    box,
    isMine,
    useCallback((item: FailedSave) => {
      if (item.text === null) return;
      try {
        const restored = formOf(JSON.parse(item.text) as ClientSheet);
        formRef.current = restored;
        setFormState(restored);
      } catch {
        // Not JSON: never the case for a text this screen sent. The form keeps what it shows.
      }
    }, []),
  );
  const kept = useFailedSaveList().filter(isMine).at(-1) ?? null;

  const setForm = (change: (form: SheetForm) => SheetForm) => {
    const next = change(formRef.current);
    formRef.current = next;
    setFormState(next);
    box.setValue(sheetText(next));
  };

  const status = box.status === "saving" ? t("sources.saving") : box.status === "saved" ? t("sources.saved") : null;
  return (
    <WorkArea header={header(status ? <p className="self-center px-1 text-sm text-fg-muted">{status}</p> : undefined)} contentClassName="max-w-list">
      <form
        data-testid="client-sheet"
        className="flex flex-col gap-6"
        onSubmit={(event) => event.preventDefault()}
        // Leaving a field saves what is waiting.
        onBlur={() => void box.flush()}
      >
        <div className="flex flex-col gap-3">
          <p className="max-w-reading text-md">{t("clientSheet.intro")}</p>
          <p data-testid="client-sheet-privacy" className="flex max-w-reading items-start gap-2 rounded-md border border-border-control bg-surface-muted px-3.5 py-2.5 text-md">
            <Icon name="lock" className="mt-0.5 shrink-0 text-fg-muted" />
            <span>
              <strong className="font-semibold">{t("clientSheet.privacy")}</strong> {t("clientSheet.beforeSending")}
            </span>
          </p>
          <TwoWays layout="bar" active="hand" hand={{ body: t("clientSheet.handBar") }} ai={{ body: t("clientSheet.aiBar") }} />
        </div>
        {box.status === "failed" || kept ? (
          <p role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-danger px-3.5 py-2 text-md font-medium text-danger">
            {t("clientSheet.saveFailed")}
            <Button size="sm" onClick={() => (box.status === "failed" || !kept ? void box.retry() : retry(kept, (sources) => setSources(caseId, sources)))}>
              {t("sources.tryAgain")}
            </Button>
          </p>
        ) : null}
        <fieldset disabled={!ready} className="flex flex-col gap-8">
          <ClientFields form={form} setForm={setForm} />
          <Section heading={t("clientSheet.peopleHeading")}>
            <People group="caregivers" form={form} setForm={setForm} />
            <People group="family" form={form} setForm={setForm} />
            <People group="professionals" form={form} setForm={setForm} />
          </Section>
          <Section heading={t("clientSheet.placesHeading")}>
            <Addresses form={form} setForm={setForm} />
            <ListBox field="schools" label={t("clientSheet.schools")} hint={t("clientSheet.listHint")} form={form} setForm={setForm} />
          </Section>
          <Section heading={t("clientSheet.contactHeading")}>
            <ListBox field="phones" label={t("clientSheet.phones")} hint={t("clientSheet.listHint")} form={form} setForm={setForm} />
            <ListBox field="emails" label={t("clientSheet.emails")} hint={t("clientSheet.listHint")} form={form} setForm={setForm} />
            <ListBox field="ids" label={t("clientSheet.ids")} hint={t("clientSheet.idsHint")} form={form} setForm={setForm} />
          </Section>
          <Section heading={t("clientSheet.otherHeading")}>
            <ListBox field="other" label={t("clientSheet.other")} hint={t("clientSheet.otherHint")} form={form} setForm={setForm} />
          </Section>
        </fieldset>
      </form>
    </WorkArea>
  );
}

type SetForm = (change: (form: SheetForm) => SheetForm) => void;

function Section({ heading, children }: { heading: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <h2 id={id} className="text-base font-semibold">
        {heading}
      </h2>
      {children}
    </section>
  );
}

/** A labelled input with an optional hint, wired so a screen reader reads both. */
function Field({
  label,
  hint,
  value,
  onChange,
  testId,
  type = "text",
  maxLength = MAX_SHEET_VALUE_LENGTH,
  readOnly = false,
  placeholder,
  inputRef,
  autoComplete = "off",
  problem,
  ...rest
}: {
  label: string;
  hint?: string;
  value: string;
  onChange?: (value: string) => void;
  testId: string;
  type?: "text" | "date";
  maxLength?: number;
  readOnly?: boolean;
  placeholder?: string;
  inputRef?: (element: HTMLInputElement | null) => void;
  autoComplete?: string;
  onBlur?: () => void;
  /** What is wrong with the value, said under the field (the field is marked invalid). */
  problem?: string | null;
  min?: string;
  max?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="max-w-measure text-sm text-fg-muted">
          {hint}
        </p>
      ) : null}
      <input
        id={id}
        ref={inputRef}
        type={type}
        value={value}
        readOnly={readOnly}
        placeholder={placeholder}
        maxLength={type === "text" ? maxLength : undefined}
        aria-describedby={[hint ? `${id}-hint` : "", problem ? `${id}-problem` : ""].filter(Boolean).join(" ") || undefined}
        aria-invalid={problem ? true : undefined}
        autoComplete={autoComplete}
        spellCheck={false}
        data-testid={testId}
        onChange={(event) => onChange?.(event.target.value)}
        className="min-h-control w-full rounded-md border border-border-control bg-surface px-3 text-base text-fg read-only:bg-surface-muted read-only:text-fg-muted placeholder:text-fg-muted aria-invalid:border-danger"
        {...rest}
      />
      {problem ? (
        <p id={`${id}-problem`} className="text-sm font-medium text-danger" data-testid={`${testId}-problem`}>
          {problem}
        </p>
      ) : null}
    </div>
  );
}

/** A list typed one per line. */
function LinesField({ label, hint, value, onChange, testId }: { label: string; hint: string; value: string; onChange: (value: string) => void; testId: string }) {
  const { t } = useTranslation();
  const id = useId();
  const problem = listProblem(value);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <p id={`${id}-hint`} className="max-w-measure text-sm text-fg-muted">
        {hint}
      </p>
      <textarea
        id={id}
        value={value}
        rows={2}
        spellCheck={false}
        aria-describedby={problem ? `${id}-hint ${id}-problem` : `${id}-hint`}
        aria-invalid={problem ? true : undefined}
        data-testid={testId}
        onChange={(event) => onChange(event.target.value)}
        className="min-h-20 w-full resize-none rounded-md border border-border-control bg-surface px-3 py-2 text-base text-fg [field-sizing:content] aria-invalid:border-danger"
      />
      {problem ? (
        <p id={`${id}-problem`} className="text-sm font-medium text-danger">
          {problem === "too-many-lines" ? t("clientSheet.tooManyLines", { max: MAX_SHEET_LIST }) : t("clientSheet.lineTooLong", { max: MAX_SHEET_VALUE_LENGTH })}
        </p>
      ) : null}
    </div>
  );
}

function ClientFields({ form, setForm }: { form: SheetForm; setForm: SetForm }) {
  const { t } = useTranslation();
  const client = form.client;
  // Said once she leaves the field, not while she types: a year typed digit by digit passes through "0002", "0020", "0201" (review round 2).
  const [dobLeft, setDobLeft] = useState(true);
  const set = (key: keyof SheetForm["client"]) => (value: string) => setForm((f) => ({ ...f, client: { ...f.client, [key]: value } }));
  // The order to type the date in, as the source dates say it (owner's decision T20): the native field follows the computer's region.
  const order = dateFieldOrder(navigator.language)
    .map((part) => t(`sources.dateParts.${part}`))
    .join("/");
  const fullName = fullNameOf({ firstName: client.firstName, lastName: client.lastName, preferredName: client.preferredName });
  return (
    <Section heading={t("clientSheet.clientHeading")}>
      <div className="grid gap-4 @split:grid-cols-2">
        <Field label={t("clientSheet.firstName")} hint={t("clientSheet.firstNameHint")} value={client.firstName} onChange={set("firstName")} testId="sheet-client-first-name" />
        <Field label={t("clientSheet.lastName")} value={client.lastName} onChange={set("lastName")} testId="sheet-client-last-name" />
      </div>
      <Field label={t("clientSheet.fullName")} hint={t("clientSheet.fullNameHint")} value={fullName} placeholder={t("clientSheet.fullNameEmpty")} readOnly testId="sheet-client-full-name" />
      <div className="grid gap-4 @split:grid-cols-2">
        <Field label={t("clientSheet.preferredName")} hint={t("clientSheet.preferredNameHint")} value={client.preferredName} onChange={set("preferredName")} testId="sheet-client-preferred-name" />
        <Field
          label={t("clientSheet.dateOfBirth")}
          hint={t("sources.dateOrder", { order })}
          type="date"
          min="1900-01-01"
          max="2100-12-31"
          value={client.dateOfBirth}
          onChange={(value) => {
            setDobLeft(false);
            setForm((f) => setDateOfBirth(f, value));
          }}
          onBlur={() => setDobLeft(true)}
          problem={dobLeft && dateOfBirthProblem(client.dateOfBirth) ? t("clientSheet.dateOfBirthProblem") : null}
          testId="sheet-client-dob"
        />
      </div>
      <LinesField label={t("clientSheet.nicknames")} hint={t("clientSheet.nicknamesHint")} value={client.nicknames} onChange={set("nicknames")} testId="sheet-client-nicknames" />
    </Section>
  );
}

const GROUP_WORDS = {
  caregivers: { heading: "caregivers", hint: "caregiversHint", one: "caregiver", add: "addCaregiver", remove: "removeCaregiver" },
  family: { heading: "family", hint: "familyHint", one: "familyMember", add: "addFamily", remove: "removeFamily" },
  professionals: { heading: "professionals", hint: "professionalsHint", one: "professional", add: "addProfessional", remove: "removeProfessional" },
} as const satisfies Record<PersonGroupKey, Record<string, string>>;

/** A group of people: one fieldset per person, "Agregar" at the foot. Adding puts the focus in the new row; removing, on "Agregar". */
function People({ group, form, setForm }: { group: PersonGroupKey; form: SheetForm; setForm: SetForm }) {
  const { t } = useTranslation();
  const words = GROUP_WORDS[group];
  const people = form[group];
  const headingId = useId();
  const focusKey = useRef<number | "add" | null>(null);
  const firstFields = useRef(new Map<number, HTMLInputElement>());
  const addRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const target = focusKey.current;
    if (target === null) return;
    // Kept until its element exists: React can run the effects of an earlier render (an
    // autosave's) first, before the new row is rendered.
    const element = target === "add" ? addRef.current : firstFields.current.get(target);
    if (!element) return;
    focusKey.current = null;
    element.focus();
  });
  const change = (key: number, field: keyof Omit<PersonForm, "key">) => (value: string) =>
    setForm((f) => ({ ...f, [group]: f[group].map((person) => (person.key === key ? { ...person, [field]: value } : person)) }));
  const full = people.length >= MAX_SHEET_PEOPLE;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3" data-testid={`sheet-${group}`}>
      <div className="flex flex-col gap-0.5">
        <h3 id={headingId} className="font-semibold">
          {t(`clientSheet.${words.heading}`)}
        </h3>
        <p className="text-sm text-fg-muted">{t(`clientSheet.${words.hint}`)}</p>
      </div>
      {people.map((person, index) => (
        <fieldset key={person.key} className="flex flex-col gap-3 rounded-lg border border-border-control p-4" data-testid={`sheet-${group}-person`}>
          <legend className="px-1 text-sm font-semibold">{t(`clientSheet.${words.one}`, { number: index + 1 })}</legend>
          <div className="grid gap-4 @split:grid-cols-2">
            <Field
              label={t("clientSheet.personFirstName")}
              value={person.firstName}
              onChange={change(person.key, "firstName")}
              testId="sheet-person-first-name"
              inputRef={(element) => {
                if (element) firstFields.current.set(person.key, element);
                else firstFields.current.delete(person.key);
              }}
            />
            <Field label={t("clientSheet.personLastName")} value={person.lastName} onChange={change(person.key, "lastName")} testId="sheet-person-last-name" />
            <Field label={t("clientSheet.relation")} hint={t("clientSheet.relationHint")} value={person.relation} onChange={change(person.key, "relation")} testId="sheet-person-relation" />
            <Field label={t("clientSheet.preferredName")} value={person.preferredName} onChange={change(person.key, "preferredName")} testId="sheet-person-preferred-name" />
          </div>
          <LinesField label={t("clientSheet.nicknames")} hint={t("clientSheet.nicknamesHint")} value={person.nicknames} onChange={change(person.key, "nicknames")} testId="sheet-person-nicknames" />
          <div>
            <Button
              size="sm"
              onClick={() => {
                focusKey.current = "add";
                setForm((f) => ({ ...f, [group]: f[group].filter((other) => other.key !== person.key) }));
              }}
            >
              {t(`clientSheet.${words.remove}`, { number: index + 1 })}
            </Button>
          </div>
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          ref={addRef}
          disabled={full}
          focusableWhenDisabled
          data-testid={`sheet-add-${group}`}
          onClick={() => {
            const person = emptyPerson();
            focusKey.current = person.key;
            setForm((f) => ({ ...f, [group]: [...f[group], person] }));
          }}
        >
          <Icon name="plus" />
          {t(`clientSheet.${words.add}`)}
        </Button>
        {full ? <p className="text-sm text-fg-muted">{t("clientSheet.peopleFull", { max: MAX_SHEET_PEOPLE })}</p> : null}
      </div>
    </section>
  );
}

function Addresses({ form, setForm }: { form: SheetForm; setForm: SetForm }) {
  const { t } = useTranslation();
  const headingId = useId();
  const focusKey = useRef<number | "add" | null>(null);
  const firstFields = useRef(new Map<number, HTMLInputElement>());
  const addRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const target = focusKey.current;
    if (target === null) return;
    // Kept until its element exists: React can run the effects of an earlier render (an
    // autosave's) first, before the new row is rendered.
    const element = target === "add" ? addRef.current : firstFields.current.get(target);
    if (!element) return;
    focusKey.current = null;
    element.focus();
  });
  const update = (key: number, change: (address: AddressForm) => AddressForm) => setForm((f) => ({ ...f, addresses: f.addresses.map((address) => (address.key === key ? change(address) : address)) }));
  const part = (key: number, name: keyof Extract<AddressForm, { mode: "parts" }>["parts"]) => (value: string) =>
    update(key, (address) => (address.mode === "parts" ? { ...address, parts: { ...address.parts, [name]: value } } : address));
  const firstRef = (key: number) => (element: HTMLInputElement | null) => {
    if (element) firstFields.current.set(key, element);
    else firstFields.current.delete(key);
  };
  const full = form.addresses.length >= MAX_SHEET_LIST;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3" data-testid="sheet-addresses">
      <h3 id={headingId} className="font-semibold">
        {t("clientSheet.addresses")}
      </h3>
      {form.addresses.map((address, index) => (
        <fieldset key={address.key} className="flex flex-col gap-3 rounded-lg border border-border-control p-4" data-testid="sheet-address">
          <legend className="px-1 text-sm font-semibold">{t("clientSheet.address", { number: index + 1 })}</legend>
          {address.mode === "parts" ? (
            <>
              <div className="grid gap-4 @split:grid-cols-[2fr_1fr]">
                <Field label={t("clientSheet.street")} value={address.parts.street} onChange={part(address.key, "street")} maxLength={ADDRESS_PART_LENGTH} testId="sheet-address-street" inputRef={firstRef(address.key)} />
                <Field label={t("clientSheet.unit")} hint={t("clientSheet.unitHint")} value={address.parts.unit} onChange={part(address.key, "unit")} maxLength={ADDRESS_PART_LENGTH} testId="sheet-address-unit" />
              </div>
              <div className="grid gap-4 @split:grid-cols-[2fr_1fr_1fr]">
                <Field label={t("clientSheet.city")} value={address.parts.city} onChange={part(address.key, "city")} maxLength={ADDRESS_PART_LENGTH} testId="sheet-address-city" />
                <Field label={t("clientSheet.state")} value={address.parts.state} onChange={part(address.key, "state")} maxLength={ADDRESS_PART_LENGTH} testId="sheet-address-state" />
                <Field label={t("clientSheet.zip")} value={address.parts.zip} onChange={part(address.key, "zip")} maxLength={ADDRESS_PART_LENGTH} testId="sheet-address-zip" />
              </div>
            </>
          ) : (
            <Field
              label={t("clientSheet.fullAddress")}
              hint={t("clientSheet.fullAddressHint")}
              value={address.line}
              onChange={(value) => update(address.key, (current) => (current.mode === "full" ? { ...current, line: value } : current))}
              testId="sheet-address-full"
              inputRef={firstRef(address.key)}
            />
          )}
          <div>
            <Button
              size="sm"
              onClick={() => {
                focusKey.current = "add";
                setForm((f) => ({ ...f, addresses: f.addresses.filter((other) => other.key !== address.key) }));
              }}
            >
              {t("clientSheet.removeAddress", { number: index + 1 })}
            </Button>
          </div>
        </fieldset>
      ))}
      <div>
        <Button
          ref={addRef}
          disabled={full}
          focusableWhenDisabled
          data-testid="sheet-add-address"
          onClick={() => {
            const address = emptyAddress();
            focusKey.current = address.key;
            setForm((f) => ({ ...f, addresses: [...f.addresses, address] }));
          }}
        >
          <Icon name="plus" />
          {t("clientSheet.addAddress")}
        </Button>
      </div>
    </section>
  );
}

function ListBox({ field, label, hint, form, setForm }: { field: ListField; label: string; hint: string; form: SheetForm; setForm: SetForm }) {
  return <LinesField label={label} hint={hint} value={form[field]} onChange={(value) => setForm((f) => ({ ...f, [field]: value }))} testId={`sheet-${field}`} />;
}
