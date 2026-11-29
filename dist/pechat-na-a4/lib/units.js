/**
 * Unit-aware helpers shared by both the Russian and English tool pages.
 *
 * The layout and the PDF are always computed in millimetres. The UI can show
 * widths in centimetres or inches and fine settings (margins, overlap) in
 * millimetres or inches. Physical sizes never change when the unit changes.
 */

import {
  INCH_MM,
  MAX_TARGET_WIDTH_CM,
  MIN_TARGET_WIDTH_CM,
} from './layout.js';

export const CM_TO_MM = 10;
export const DEFAULT_WIDTH_MM = 600;
export const DEFAULT_MARGIN_MM = 10;
export const DEFAULT_OVERLAP_MM = 10;

export const MIN_TARGET_WIDTH_MM = MIN_TARGET_WIDTH_CM * CM_TO_MM;
export const MAX_TARGET_WIDTH_MM = MAX_TARGET_WIDTH_CM * CM_TO_MM;

function validUnit(unit) {
  return unit === 'in' ? 'in' : 'cm';
}

export function isEnUsLocale(locale) {
  return /^en[-_]us(?:\b|$)/i.test(String(locale || ''));
}

export function primaryLanguage(locale) {
  return String(locale || '').toLowerCase().split(/[-_]/)[0];
}

export function widthToMm(value, unit) {
  return validUnit(unit) === 'in' ? value * INCH_MM : value * CM_TO_MM;
}

export function mmToWidth(mm, unit) {
  return validUnit(unit) === 'in' ? mm / INCH_MM : mm / CM_TO_MM;
}

export function fineToMm(value, unit) {
  return validUnit(unit) === 'in' ? value * INCH_MM : value;
}

export function mmToFine(mm, unit) {
  return validUnit(unit) === 'in' ? mm / INCH_MM : mm;
}

export function widthUnitSymbol(unit, locale) {
  if (validUnit(unit) === 'in') return locale === 'en' ? 'in' : 'дюйм.';
  return locale === 'en' ? 'cm' : 'см';
}

export function fineUnitSymbol(unit, locale) {
  if (validUnit(unit) === 'in') return locale === 'en' ? 'in' : 'дюйм.';
  return locale === 'en' ? 'mm' : 'мм';
}

/**
 * Converts the current UI values from one unit to another without changing
 * their physical size.
 * @param {{width: number, margin: number, overlap: number}} values
 * @param {'cm'|'in'} fromUnit
 * @param {'cm'|'in'} toUnit
 */
export function convertDimensions(values, fromUnit, toUnit) {
  const from = validUnit(fromUnit);
  const to = validUnit(toUnit);
  if (from === to) {
    return {
      width: values.width,
      margin: values.margin,
      overlap: values.overlap,
    };
  }

  return {
    width: mmToWidth(widthToMm(values.width, from), to),
    margin: mmToFine(fineToMm(values.margin, from), to),
    overlap: mmToFine(fineToMm(values.overlap, from), to),
  };
}

/**
 * Parses a decimal typed into a text field. Both a dot and a comma work as
 * the decimal separator; anything else is not a number.
 */
export function parseDecimal(raw) {
  const normalized = String(raw)
    .trim()
    .replace(/\s+/g, '')
    .replace(',', '.');
  if (!normalized) return Number.NaN;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/**
 * Resolves the canonical millimetre value of an input field. `previous` is the
 * `{ text, mm }` pair written after the last unit switch or read. While the
 * displayed text has not changed, its exact millimetres are kept even when the
 * shown value was rounded for display. A real edit parses the new text.
 * @param {string} raw
 * @param {{text: string, mm: number}|null|undefined} previous
 * @param {(value: number) => number} toMm
 */
export function resolveFieldMm(raw, previous, toMm) {
  if (previous && raw === previous.text) return previous.mm;
  return toMm(parseDecimal(raw));
}

/**
 * Initial paper and units for a page. Only the English page reacts to an
 * en-US browser locale; every other case keeps A4 and centimetres.
 */
export function defaultSettings({
  pageLocale = 'ru',
  browserLocale = '',
} = {}) {
  const letter = pageLocale === 'en' && isEnUsLocale(browserLocale);
  const unit = letter ? 'in' : 'cm';

  return {
    paper: letter ? 'letter' : 'a4',
    unit,
    width: mmToWidth(DEFAULT_WIDTH_MM, unit),
    margin: mmToFine(DEFAULT_MARGIN_MM, unit),
    overlap: mmToFine(DEFAULT_OVERLAP_MM, unit),
    widthMm: DEFAULT_WIDTH_MM,
    marginMm: DEFAULT_MARGIN_MM,
    overlapMm: DEFAULT_OVERLAP_MM,
    calibration: false,
  };
}

/**
 * Formats a value for an input field. The input always accepts a dot as the
 * decimal separator; the parser also accepts a comma.
 */
export function formatInputNumber(value, unit) {
  if (!Number.isFinite(value)) return '';
  const digits = validUnit(unit) === 'in' ? 5 : 3;
  const factor = 10 ** digits;
  return String(Math.round(value * factor) / factor);
}
