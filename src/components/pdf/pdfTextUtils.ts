export interface PageTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  startChar: number;
  endChar: number;
}

export interface PageData {
  pageNumber: number;
  items: PageTextItem[];
  fullText: string;
  originalWidth: number;
  originalHeight: number;
}

export interface GlobalHighlight {
  startPage: number;
  endPage: number;
  startUnscaledY: number;
  endUnscaledBottom: number;
  minX: number;
  maxX: number;
  pageWidth: number;
  top: number;
  left: number;
  width: number;
  height: number;
}

export function normalizeSearchText(str: string): string {
  if (!str) return '';
  return str
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getCleanTitle(title?: string) {
  if (!title) return { normTitle: '', normTitleWithoutNum: '', baseTitle: '' };
  const base = title.replace(/\s*\(\s*parte\s*\d+\s*\)/gi, '').trim();
  const normTitle = normalizeSearchText(base);
  const normTitleWithoutNum = normTitle.replace(/^[0-9.\s]+/, '').trim();
  return { normTitle, normTitleWithoutNum, baseTitle: base };
}

export function isIndexTitle(line?: string): boolean {
  if (!line) return false;
  const t = line
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[:\s]+$/, '');
  return (
    t === 'indice' ||
    t === 'indices' ||
    t === 'tabla de contenidos' ||
    t === 'tabla de contenido' ||
    t === 'taboa de contidos' ||
    t === 'taboa de contido' ||
    t === 'table of contents' ||
    t === 'contenidos' ||
    t === 'contidos' ||
    t === 'sumario' ||
    t === 'summary' ||
    t === 'indice de contenidos' ||
    t === 'indice de contidos'
  );
}

export function isTocPage(pageData: PageData): boolean {
  if (pageData.pageNumber > 6) return false;
  const norm = normalizeSearchText(pageData.fullText);
  if (
    norm.includes('taboa de contidos') ||
    norm.includes('tabla de contenidos') ||
    norm.includes('indice') ||
    norm.includes('sumario') ||
    norm.includes('table of contents')
  ) {
    return true;
  }
  const dotMatches = (pageData.fullText.match(/\.{3,}|\s\.\s\.\s|\.{2,}\s*\d+/g) || []).length;
  if (dotMatches >= 3) return true;

  const lines = pageData.fullText.split('\n');
  let pageNumLines = 0;
  for (const line of lines) {
    if (/\.{2,}\s*\d{1,3}$|\s{3,}\d{1,3}$/.test(line.trim())) {
      pageNumLines++;
    }
  }
  return pageNumLines >= 3;
}

export function isIgnoredPageFooterOrArtifact(item: PageTextItem, pageHeight?: number): boolean {
  if (!item.str) return true;
  const s = item.str.trim();
  if (!s) return true;

  if (
    /https?:\/\/|www\.|\.php\b|\.html?\b|\/centros\/|\/aulavirtual\/|\.gal\b|\.es\/|\.com\//i.test(s)
  ) {
    return true;
  }
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}(?:,\s*\d{1,2}:\d{2})?/.test(s)) {
    return true;
  }
  if (/^\d{1,3}\s*\/\s*\d{1,3}$/.test(s)) return true;
  if (/^(página|páxina|pag\.|pág\.)\s*\d+/i.test(s)) return true;

  if (pageHeight && pageHeight > 0 && item.y > pageHeight - 42) {
    if (/https?|xunta|gal|print|index|edu|fp|\d+\/\d+|\d+/i.test(s)) {
      return true;
    }
  }
  return false;
}
