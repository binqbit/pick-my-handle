import { validateProfile, type BrandProfile, type EmailProviderId } from '@pmh/core';

/**
 * Per-field validator: returns the error message for every required field that
 * is currently missing or invalid. Fields absent from the result are complete.
 */
export type FieldValidator<V, F extends string> = (values: V) => Partial<Record<F, string>>;

export interface Completeness<F extends string> {
  completed: number;
  total: number;
  /** `completed / total`, or 1 when there are no required fields. */
  ratio: number;
  /** Required fields that are missing or invalid, in `requiredFields` order. */
  missingOrInvalid: F[];
  /** Error message for each entry of `missingOrInvalid`, same order. */
  errors: string[];
}

/**
 * Pure completeness calculation. A required field counts as completed only if
 * `validate` reports no problem for it (validators treat empty as a problem).
 */
export function computeCompleteness<V, F extends string>(
  values: V,
  requiredFields: readonly F[],
  validate: FieldValidator<V, F>,
): Completeness<F> {
  const problems = validate(values);
  const missingOrInvalid: F[] = [];
  const errors: string[] = [];
  for (const field of requiredFields) {
    const message = problems[field];
    if (message !== undefined) {
      missingOrInvalid.push(field);
      errors.push(message);
    }
  }
  const total = requiredFields.length;
  const completed = total - missingOrInvalid.length;
  return { completed, total, ratio: total ? completed / total : 1, missingOrInvalid, errors };
}

// ---------------------------------------------------------------------------
// PreparationPage binding
// ---------------------------------------------------------------------------

/** The slice of PreparationPage state that the existing validation looks at. */
export interface PrepareFormState {
  profile: Partial<BrandProfile>;
  email: EmailProviderId;
  existingEmail: string;
}

/** Required Prepare fields. `name` is satisfied by a brand name OR a first name. */
export type PrepareField = 'name' | 'birthDate' | 'existingEmail';

export const PREPARE_FIELD_LABELS: Record<PrepareField, string> = {
  name: 'Brand name (or first name)',
  birthDate: 'Birth date',
  existingEmail: 'Existing email',
};

/** Same message PreparationPage shows for a missing custom email. */
export const EXISTING_EMAIL_ERROR = 'Enter your existing email.';

/** A known-valid birth date, used to isolate the name rule of `validateProfile`. */
const VALID_BIRTH_DATE = '2000-01-01';
/** A known-valid name, used to isolate the birth-date rule of `validateProfile`. */
const VALID_NAME = 'x';

/** Required fields for the given form state (existing email only for "custom"). */
export function prepareRequiredFields(state: Pick<PrepareFormState, 'email'>): PrepareField[] {
  return state.email === 'custom' ? ['name', 'birthDate', 'existingEmail'] : ['name', 'birthDate'];
}

/**
 * Attributes the existing `validateProfile` errors to fields by running it with
 * every other rule satisfied, so the rules themselves stay in `@pmh/core`.
 */
export const validatePrepareFields: FieldValidator<PrepareFormState, PrepareField> = (state) => {
  const out: Partial<Record<PrepareField, string>> = {};
  const p = state.profile;
  const [nameError] = validateProfile({
    brandName: p.brandName,
    firstName: p.firstName,
    birthDate: VALID_BIRTH_DATE,
  });
  if (nameError) out.name = nameError;
  const [dateError] = validateProfile({ brandName: VALID_NAME, birthDate: p.birthDate ?? '' });
  if (dateError) out.birthDate = dateError;
  if (state.email === 'custom' && !state.existingEmail.trim())
    out.existingEmail = EXISTING_EMAIL_ERROR;
  return out;
};

/** Completeness of the PreparationPage form, with human labels for missing fields. */
export function prepareCompleteness(
  state: PrepareFormState,
): Completeness<PrepareField> & { missingLabels: string[] } {
  const result = computeCompleteness(state, prepareRequiredFields(state), validatePrepareFields);
  return { ...result, missingLabels: result.missingOrInvalid.map((f) => PREPARE_FIELD_LABELS[f]) };
}
