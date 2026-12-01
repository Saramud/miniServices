/**
 * Geometry for splitting one large image across sheets at a physical scale.
 * All public dimensions are millimetres unless the name says otherwise.
 * This module is dependency-free and runs in the browser and in Node.
 */

export const INCH_MM = 25.4;

export const A4_SIZES = Object.freeze({
  portrait: Object.freeze({ widthMm: 210, heightMm: 297 }),
  landscape: Object.freeze({ widthMm: 297, heightMm: 210 }),
});

export const LETTER_SIZES = Object.freeze({
  portrait: Object.freeze({ widthMm: 215.9, heightMm: 279.4 }),
  landscape: Object.freeze({ widthMm: 279.4, heightMm: 215.9 }),
});

export const PAPER_SIZES = Object.freeze({
  a4: A4_SIZES,
  a3: Object.freeze({
    portrait: Object.freeze({ widthMm: 297, heightMm: 420 }),
    landscape: Object.freeze({ widthMm: 420, heightMm: 297 }),
  }),
  letter: LETTER_SIZES,
});

export const PAPER_NAMES = Object.freeze({
  a4: 'A4',
  a3: 'A3',
  letter: 'US Letter',
});

export const PT_PER_MM = 72 / INCH_MM;
export const MAX_ARTWORK_SHEETS = 100;
export const MIN_TARGET_WIDTH_CM = 5;
export const MIN_MARGIN_MM = 5;
export const MAX_MARGIN_MM = 20;
export const MAX_TARGET_WIDTH_CM = 300;
export const MAX_OVERLAP_MM = 20;
export const EPSILON = 1e-7;

export const CROP_MARKS = Object.freeze({
  gapMm: 1,
  lengthMm: 3,
  widthPt: 0.45,
});

export const PDF_LABEL = Object.freeze({
  widthMm: 120,
  heightMm: 5.5,
});

export const CALIBRATION_HINT = Object.freeze({
  widthMm: 150,
  heightMm: 6,
});

export const CALIBRATION_SQUARE_MM = 50;

export function mmToPt(mm) {
  return mm * PT_PER_MM;
}

export function getPageSize(orientation, paper = 'a4') {
  const sizes = PAPER_SIZES[paper];
  if (!sizes) {
    throw new Error(`Неизвестная бумага: ${paper}`);
  }
  const size = sizes[orientation];
  if (!size) {
    throw new Error(`Неизвестная ориентация страницы: ${orientation}`);
  }
  return {
    widthMm: size.widthMm,
    heightMm: size.heightMm,
    paper,
    name: PAPER_NAMES[paper],
  };
}

function coverCount(sizeMm, contentMm, stepMm) {
  if (sizeMm <= contentMm + EPSILON) return 1;
  if (!(stepMm > 0)) return Number.POSITIVE_INFINITY;
  return Math.max(1, Math.ceil((sizeMm - contentMm) / stepMm - EPSILON) + 1);
}

function resolveOrientation(input) {
  if (input.orientation !== 'auto') return input.orientation;
  const { imageWidthPx, imageHeightPx, targetWidthCm, paper = 'a4', marginMm = 10, overlapMm = 10 } = input;
  const width = targetWidthCm * 10;
  const height = width * imageHeightPx / imageWidthPx;
  function count(orientation) {
    const page = PAPER_SIZES[paper]?.[orientation];
    if (!page) return Infinity;
    const x = page.widthMm - marginMm * 2;
    const y = page.heightMm - marginMm * 2;
    return coverCount(width, x, x - overlapMm) * coverCount(height, y, y - overlapMm);
  }
  return count('landscape') < count('portrait') ? 'landscape' : 'portrait';
}

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

function formatUiNumber(value, locale, digits = 2) {
  if (!Number.isFinite(value)) return '—';
  const factor = 10 ** digits;
  let text = (Math.round(value * factor) / factor).toFixed(digits);
  if (text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return locale === 'en' ? text : text.replace('.', ',');
}

function validationCopy(locale, paper, unit) {
  const en = locale === 'en';
  const paperName = PAPER_NAMES[paper] || PAPER_NAMES.a4;
  const widthWord = en
    ? unit === 'in'
      ? 'in'
      : 'cm'
    : unit === 'in'
      ? 'дюйм.'
      : 'см';
  const fineWord = en
    ? unit === 'in'
      ? 'in'
      : 'mm'
    : unit === 'in'
      ? 'дюйм.'
      : 'мм';
  const width = (mm) =>
    formatUiNumber(unit === 'in' ? mm / INCH_MM : mm / 10, locale);
  const fine = (mm) =>
    formatUiNumber(unit === 'in' ? mm / INCH_MM : mm, locale);

  return {
    image: en
      ? 'The image is missing or its size could not be read.'
      : 'Изображение не загружено или не удалось определить его размер.',
    orientation: en
      ? `Choose portrait or landscape ${paperName}.`
      : `Выберите книжную или альбомную ориентацию ${paperName}.`,
    widthRange: en
      ? `Width must be between ${width(MIN_TARGET_WIDTH_CM * 10)} and ${width(
          MAX_TARGET_WIDTH_CM * 10,
        )} ${widthWord}.`
      : `Ширина должна быть от ${width(MIN_TARGET_WIDTH_CM * 10)} до ${width(
          MAX_TARGET_WIDTH_CM * 10,
        )} ${widthWord}.`,
    widthMax: en
      ? `Maximum width is ${width(MAX_TARGET_WIDTH_CM * 10)} ${widthWord}.`
      : `Максимальная ширина — ${width(MAX_TARGET_WIDTH_CM * 10)} ${widthWord}.`,
    marginMin: en
      ? `Margins must be at least ${fine(
          MIN_MARGIN_MM,
        )} ${fineWord}, otherwise crop marks will not fit beside the image.`
      : `Поля должны быть не меньше ${fine(
          MIN_MARGIN_MM,
        )} ${fineWord}, иначе метки обрезки не поместятся рядом с изображением.`,
    marginMax: en
      ? `Maximum margins are ${fine(MAX_MARGIN_MM)} ${fineWord}.`
      : `Максимальные поля — ${fine(MAX_MARGIN_MM)} ${fineWord}.`,
    overlapNegative: en
      ? 'Overlap cannot be negative.'
      : 'Нахлёст не может быть отрицательным.',
    overlapMax: en
      ? `Maximum overlap is ${fine(MAX_OVERLAP_MM)} ${fineWord}.`
      : `Максимальный нахлёст — ${fine(MAX_OVERLAP_MM)} ${fineWord}.`,
    marginNoSpace: en
      ? `The margins leave no room for the image on a ${paperName} page.`
      : `Поля не оставляют места для изображения на странице ${paperName}.`,
    overlapNoSpace: en
      ? 'Overlap must be smaller than the printable page area.'
      : 'Нахлёст должен быть меньше печатной области страницы.',
    tooMany: (sheetCount) =>
      en
        ? Number.isFinite(sheetCount)
          ? `This would create ${sheetCount} sheets, over the limit of ${MAX_ARTWORK_SHEETS}. Reduce the image width.`
          : 'Too many sheets. Reduce the image width.'
        : Number.isFinite(sheetCount)
          ? `Получается листов: ${sheetCount} — больше лимита ${MAX_ARTWORK_SHEETS}. Уменьшите ширину изображения.`
          : 'Слишком много листов. Уменьшите ширину изображения.',
  };
}

/**
 * Validates user settings without building the tile list.
 * @returns {{field: string, message: string}[]}
 */
export function validateSettings(input) {
  const errors = [];
  const {
    imageWidthPx,
    imageHeightPx,
    targetWidthCm,
    marginMm,
    overlapMm,
    paper = 'a4',
    locale = 'ru',
    unit = 'cm',
  } = input;
  const orientation = resolveOrientation(input);
  const copy = validationCopy(locale, paper, unit);

  if (!finitePositive(imageWidthPx) || !finitePositive(imageHeightPx)) {
    errors.push({ field: 'image', message: copy.image });
  }

  if (!PAPER_SIZES[paper]) {
    errors.push({
      field: 'paper',
      message:
        locale === 'en'
          ? 'Choose A4, A3 or US Letter paper.'
          : 'Выберите бумагу A4, A3 или US Letter.',
    });
  }

  if (!PAPER_SIZES[paper]?.[orientation]) {
    errors.push({
      field: 'orientation',
      message: copy.orientation,
    });
  }

  if (
    !finitePositive(targetWidthCm) ||
    targetWidthCm < MIN_TARGET_WIDTH_CM
  ) {
    errors.push({
      field: 'widthCm',
      message: copy.widthRange,
    });
  } else if (targetWidthCm > MAX_TARGET_WIDTH_CM) {
    errors.push({
      field: 'widthCm',
      message: copy.widthMax,
    });
  }

  if (!Number.isFinite(marginMm) || marginMm < MIN_MARGIN_MM) {
    errors.push({
      field: 'marginMm',
      message: copy.marginMin,
    });
  } else if (marginMm > MAX_MARGIN_MM) {
    errors.push({
      field: 'marginMm',
      message: copy.marginMax,
    });
  }

  if (!Number.isFinite(overlapMm) || overlapMm < 0) {
    errors.push({
      field: 'overlapMm',
      message: copy.overlapNegative,
    });
  } else if (overlapMm > MAX_OVERLAP_MM) {
    errors.push({
      field: 'overlapMm',
      message: copy.overlapMax,
    });
  }

  const page = PAPER_SIZES[paper]?.[orientation];
  const measurable =
    page &&
    finitePositive(imageWidthPx) &&
    finitePositive(imageHeightPx) &&
    Number.isFinite(targetWidthCm) &&
    targetWidthCm > 0 &&
    Number.isFinite(marginMm) &&
    marginMm > 0 &&
    Number.isFinite(overlapMm) &&
    overlapMm >= 0;

  if (measurable) {
    const contentWidthMm = page.widthMm - marginMm * 2;
    const contentHeightMm = page.heightMm - marginMm * 2;

    if (contentWidthMm <= 0 || contentHeightMm <= 0) {
      if (!errors.some((error) => error.field === 'marginMm')) {
        errors.push({
          field: 'marginMm',
          message: copy.marginNoSpace,
        });
      }
    } else if (overlapMm >= contentWidthMm || overlapMm >= contentHeightMm) {
      if (!errors.some((error) => error.field === 'overlapMm')) {
        errors.push({
          field: 'overlapMm',
          message: copy.overlapNoSpace,
        });
      }
    } else {
      const imageWidthMm = targetWidthCm * 10;
      const imageHeightMm = imageWidthMm * (imageHeightPx / imageWidthPx);
      const cols = coverCount(
        imageWidthMm,
        contentWidthMm,
        contentWidthMm - overlapMm,
      );
      const rows = coverCount(
        imageHeightMm,
        contentHeightMm,
        contentHeightMm - overlapMm,
      );
      const sheetCount = cols * rows;

      if (!Number.isFinite(sheetCount) || sheetCount > MAX_ARTWORK_SHEETS) {
        errors.push({
          field: 'widthCm',
          message: copy.tooMany(sheetCount),
        });
      }
    }
  }

  return errors;
}

/**
 * Builds the complete sheet geometry.
 * A tile stores the source rectangle in the large image and the visible size
 * on its A4 page. The page itself always starts at (margin, margin).
 */
export function computeLayout(input) {
  const {
    imageWidthPx,
    imageHeightPx,
    targetWidthCm,
    marginMm = 10,
    overlapMm = 10,
    calibration = false,
    paper = 'a4',
  } = input;

  const orientation = resolveOrientation(input) ?? 'portrait';
  const page = getPageSize(orientation, paper);
  const imageWidthMm = targetWidthCm * 10;
  const imageHeightMm = imageWidthMm * (imageHeightPx / imageWidthPx);
  const contentWidthMm = page.widthMm - marginMm * 2;
  const contentHeightMm = page.heightMm - marginMm * 2;
  const stepX = contentWidthMm - overlapMm;
  const stepY = contentHeightMm - overlapMm;

  const cols = coverCount(imageWidthMm, contentWidthMm, stepX);
  const rows = coverCount(imageHeightMm, contentHeightMm, stepY);
  const sheetCount = cols * rows;
  const tooManySheets =
    !Number.isFinite(sheetCount) || sheetCount > MAX_ARTWORK_SHEETS;

  const tiles = [];

  if (!tooManySheets) {
    let index = 0;
    for (let row = 1; row <= rows; row += 1) {
      const y0Mm = (row - 1) * stepY;
      const heightMm = Math.min(contentHeightMm, imageHeightMm - y0Mm);

      for (let col = 1; col <= cols; col += 1) {
        const x0Mm = (col - 1) * stepX;
        const widthMm = Math.min(contentWidthMm, imageWidthMm - x0Mm);
        index += 1;

        tiles.push({
          index,
          row,
          col,
          x0Mm,
          y0Mm,
          widthMm,
          heightMm,
          hasRightNeighbour: col < cols,
          hasBottomNeighbour: row < rows,
        });
      }
    }
  }

  return {
    page: {
      orientation,
      paper,
      name: page.name,
      widthMm: page.widthMm,
      heightMm: page.heightMm,
    },
    paper,
    image: {
      widthMm: imageWidthMm,
      heightMm: imageHeightMm,
      widthCm: imageWidthMm / 10,
      heightCm: imageHeightMm / 10,
      aspect: imageHeightPx / imageWidthPx,
      pixelWidth: imageWidthPx,
      pixelHeight: imageHeightPx,
      dpiAtTarget:
        imageWidthPx / (imageWidthMm / 25.4),
    },
    content: {
      widthMm: contentWidthMm,
      heightMm: contentHeightMm,
    },
    marginMm,
    overlapMm,
    stepX,
    stepY,
    cols,
    rows,
    sheetCount,
    calibrationPage: Boolean(calibration),
    pageCount: tooManySheets ? sheetCount : sheetCount + (calibration ? 1 : 0),
    tooManySheets,
    maxSheets: MAX_ARTWORK_SHEETS,
    tiles,
  };
}

/**
 * Crop marks are short L-shaped rules placed outside the image rectangle.
 * Coordinates use the page's top-left origin, in millimetres.
 */
export function cropMarksMm(layout, tile) {
  const x = layout.marginMm;
  const y = layout.marginMm;
  const w = tile.widthMm;
  const h = tile.heightMm;
  const gap = CROP_MARKS.gapMm;
  const len = CROP_MARKS.lengthMm;

  return [
    // top-left
    { x1Mm: x - gap - len, y1Mm: y - gap, x2Mm: x - gap, y2Mm: y - gap },
    { x1Mm: x - gap, y1Mm: y - gap - len, x2Mm: x - gap, y2Mm: y - gap },
    // top-right
    { x1Mm: x + w + gap, y1Mm: y - gap, x2Mm: x + w + gap + len, y2Mm: y - gap },
    { x1Mm: x + w + gap, y1Mm: y - gap - len, x2Mm: x + w + gap, y2Mm: y - gap },
    // bottom-left
    { x1Mm: x - gap - len, y1Mm: y + h + gap, x2Mm: x - gap, y2Mm: y + h + gap },
    { x1Mm: x - gap, y1Mm: y + h + gap, x2Mm: x - gap, y2Mm: y + h + gap + len },
    // bottom-right
    { x1Mm: x + w + gap, y1Mm: y + h + gap, x2Mm: x + w + gap + len, y2Mm: y + h + gap },
    { x1Mm: x + w + gap, y1Mm: y + h + gap, x2Mm: x + w + gap, y2Mm: y + h + gap + len },
  ];
}

export function cropMarksPdf(layout, tile) {
  const pageHeightPt = mmToPt(layout.page.heightMm);
  return cropMarksMm(layout, tile).map((mark) => ({
    x1Pt: mmToPt(mark.x1Mm),
    y1Pt: pageHeightPt - mmToPt(mark.y1Mm),
    x2Pt: mmToPt(mark.x2Mm),
    y2Pt: pageHeightPt - mmToPt(mark.y2Mm),
  }));
}

export function labelPlacementMm(layout) {
  const widthMm = Math.min(PDF_LABEL.widthMm, layout.page.widthMm - 12);
  const heightMm = Math.min(
    PDF_LABEL.heightMm,
    layout.marginMm - 2,
  );
  return {
    xMm: (layout.page.widthMm - widthMm) / 2,
    yMm: Math.max(1, (layout.marginMm - heightMm) / 2),
    widthMm,
    heightMm,
  };
}

export function calibrationGeometry(layout) {
  const sizeMm = CALIBRATION_SQUARE_MM;
  const pageWidthMm = layout.page.widthMm;
  const pageHeightMm = layout.page.heightMm;
  const xMm = (pageWidthMm - sizeMm) / 2;
  const yMm = Math.max(
    30,
    pageHeightMm / 2 - sizeMm / 2 + 8,
  );

  const hintWidthMm = Math.min(
    CALIBRATION_HINT.widthMm,
    pageWidthMm - 16,
  );
  const hintHeightMm = CALIBRATION_HINT.heightMm;
  const hintXMm = (pageWidthMm - hintWidthMm) / 2;
  const hintYMm = Math.min(
    pageHeightMm - hintHeightMm - 10,
    yMm + sizeMm + 14,
  );

  return {
    sizeMm,
    square: {
      xMm,
      yMm,
      widthMm: sizeMm,
      heightMm: sizeMm,
    },
    title: labelPlacementMm(layout),
    hint: {
      xMm: hintXMm,
      yMm: hintYMm,
      widthMm: hintWidthMm,
      heightMm: hintHeightMm,
    },
  };
}

/**
 * Pure PDF geometry for one artwork page. The full image is placed once per
 * page at its physical size and shifted so the tile's source origin lands at
 * the content origin. A clip rectangle keeps only the needed part visible.
 */
export function pdfPlacement(layout, tile) {
  const pageWidthPt = mmToPt(layout.page.widthMm);
  const pageHeightPt = mmToPt(layout.page.heightMm);
  const marginPt = mmToPt(layout.marginMm);
  const imageWidthPt = mmToPt(layout.image.widthMm);
  const imageHeightPt = mmToPt(layout.image.heightMm);
  const visibleWidthPt = mmToPt(tile.widthMm);
  const visibleHeightPt = mmToPt(tile.heightMm);

  return {
    pageWidthPt,
    pageHeightPt,
    clip: {
      xPt: marginPt,
      yPt: pageHeightPt - marginPt - visibleHeightPt,
      widthPt: visibleWidthPt,
      heightPt: visibleHeightPt,
    },
    image: {
      a: imageWidthPt,
      b: 0,
      c: 0,
      d: imageHeightPt,
      e: marginPt - mmToPt(tile.x0Mm),
      f: pageHeightPt - marginPt - imageHeightPt + mmToPt(tile.y0Mm),
    },
    marks: cropMarksPdf(layout, tile),
    label: labelPlacementMm(layout),
  };
}
