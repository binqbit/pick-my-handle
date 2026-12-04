/**
 * Returns the primary language subtag of a BCP 47 tag, lower-cased
 * ("uk-UA" → "uk", "pt_BR" → "pt"). Falls back to "en" for empty or
 * malformed input.
 */
export function primaryLanguage(tag: string | null | undefined, fallback = 'en'): string {
  const primary = (tag ?? '').trim().split(/[-_]/)[0]?.toLowerCase() ?? '';
  return /^[a-z]{2,8}$/.test(primary) ? primary : fallback;
}

/**
 * Sets `<html lang>` from the user's locale so `:lang(uk)` / `:lang(ru)`
 * typography rules and assistive tech see the right language.
 */
export function applyDocumentLang(
  doc: Document = document,
  nav: Pick<Navigator, 'language'> | undefined = typeof navigator === 'undefined'
    ? undefined
    : navigator,
): string {
  const lang = primaryLanguage(nav?.language);
  doc.documentElement.lang = lang;
  return lang;
}
