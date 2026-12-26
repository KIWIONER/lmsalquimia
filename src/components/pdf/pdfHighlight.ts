import {
    type PageData,
    type GlobalHighlight,
    normalizeSearchText,
    getCleanTitle,
    isIndexTitle,
    isTocPage,
    isIgnoredPageFooterOrArtifact,
} from "./pdfTextUtils";

export type RawHighlightData = Omit<GlobalHighlight, "top" | "left" | "width" | "height">;

export function recalculateHighlightPositions(
    hlData: RawHighlightData,
    scale: number
): GlobalHighlight | null {
    const startPageElem = document.getElementById(`pdf-page-${hlData.startPage}`);
    const endPageElem = document.getElementById(`pdf-page-${hlData.endPage}`);
    if (!startPageElem || !endPageElem) return null;

    const startOffsetTop = startPageElem.offsetTop;
    const endOffsetTop = endPageElem.offsetTop;
    const startOffsetLeft = startPageElem.offsetLeft;

    const paddingX = 10;
    const paddingY = 8;

    const startLocalY = Math.max(0, (hlData.startUnscaledY - paddingY) * scale);
    const endLocalBottom = (hlData.endUnscaledBottom + paddingY) * scale;

    const globalTop = startOffsetTop + startLocalY;
    const globalBottom = endOffsetTop + endLocalBottom;
    const globalHeight = Math.max(30, globalBottom - globalTop);

    const boxLeft = Math.max(0, (hlData.minX - paddingX) * scale);
    const boxWidth = Math.min(
        hlData.pageWidth * scale - boxLeft,
        (hlData.maxX - hlData.minX + paddingX * 2) * scale
    );

    return {
        ...hlData,
        top: globalTop,
        left: startOffsetLeft + boxLeft,
        width: boxWidth,
        height: globalHeight,
    };
}

interface ComputeHighlightParams {
    pageDataList: PageData[];
    cardTitle?: string;
    cardContent?: string;
    cardIndex?: number;
    manualSearch: string;
}

export function computeRawHighlight({
    pageDataList,
    cardTitle,
    cardContent,
    cardIndex,
    manualSearch,
}: ComputeHighlightParams): RawHighlightData | null {
    const cleanManual = normalizeSearchText(manualSearch);
    const { normTitle, normTitleWithoutNum } = getCleanTitle(cardTitle);
    const normTitleWords = normTitle.split(" ").filter((w: string) => w.length >= 3);

    const isCurrentCardAnIndex =
        isIndexTitle(cardTitle) ||
        (cardIndex === 0 &&
            (normTitle.includes("indice") ||
                normTitle.includes("contidos") ||
                normTitle.includes("contenidos") ||
                Boolean(cardContent && (cardContent.includes("....") || cardContent.includes("...")))));

    const cleanContent = (cardContent || "").replace(/<[^>]*>/g, " ");
    const normContent = normalizeSearchText(cleanContent);
    const contentWords = normContent.split(" ").filter((w) => w.length >= 3);
    const contentWordsSet = new Set(contentWords);

    const start4Grams: string[] = [];
    for (let i = 0; i < Math.min(20, contentWords.length - 3); i++) {
        start4Grams.push(contentWords.slice(i, i + 4).join(" "));
    }

    const startPhrases: string[] = [];
    for (let i = 0; i < Math.min(25, contentWords.length - 2); i++) {
        startPhrases.push(contentWords.slice(i, i + 3).join(" "));
    }

    const endPhrases: string[] = [];
    const endStartIdx = Math.max(0, contentWords.length - 25);
    for (let i = endStartIdx; i < contentWords.length - 2; i++) {
        endPhrases.push(contentWords.slice(i, i + 3).join(" "));
    }
    for (let i = Math.max(0, contentWords.length - 10); i < contentWords.length - 1; i++) {
        endPhrases.push(contentWords.slice(i, i + 2).join(" "));
    }

    let startPageNumber = -1;

    if (cleanManual && cleanManual.length >= 2) {
        for (const pageData of pageDataList) {
            if (normalizeSearchText(pageData.fullText).includes(cleanManual)) {
                startPageNumber = pageData.pageNumber;
                break;
            }
        }
    } else {
        let maxScore = -1;
        for (const pageData of pageDataList) {
            const isToc = isTocPage(pageData);
            if (isCurrentCardAnIndex) {
                if (!isToc && pageData.pageNumber > 3) continue;
            } else if (isToc) {
                continue;
            }

            const normPageText = normalizeSearchText(pageData.fullText);
            let score = 0;

            if (normTitle.length >= 5 && normPageText.includes(normTitle)) score += 600;
            for (const g4 of start4Grams) {
                if (normPageText.includes(g4)) score += 350;
            }
            for (const sp of startPhrases) {
                if (normPageText.includes(sp)) score += 150;
            }
            if (normTitleWithoutNum.length >= 5 && normPageText.includes(normTitleWithoutNum)) {
                const hasSomeContent =
                    startPhrases.some((sp) => normPageText.includes(sp)) ||
                    start4Grams.some((g4) => normPageText.includes(g4));
                if (hasSomeContent) score += 200;
            }

            const pageWords = normPageText.split(" ").filter((w) => w.length >= 3);
            score += pageWords.filter((w) => contentWordsSet.has(w)).length;

            if (score > maxScore) {
                maxScore = score;
                startPageNumber = pageData.pageNumber;
            }
        }
    }

    if (startPageNumber === -1) startPageNumber = 1;
    const startPageData = pageDataList.find((p) => p.pageNumber === startPageNumber);
    if (!startPageData || startPageData.items.length === 0) return null;

    let firstMatchedIdx = -1;

    if (cleanManual) {
        for (let i = 0; i < startPageData.items.length; i++) {
            if (normalizeSearchText(startPageData.items[i].str).includes(cleanManual)) {
                firstMatchedIdx = i;
                break;
            }
        }
    } else {
        let contentStartIdx = -1;
        for (let i = 0; i < startPageData.items.length; i++) {
            if (isIgnoredPageFooterOrArtifact(startPageData.items[i], startPageData.originalHeight)) continue;
            const windowStr = [
                startPageData.items[i]?.str || "",
                startPageData.items[i + 1]?.str || "",
                startPageData.items[i + 2]?.str || "",
                startPageData.items[i + 3]?.str || "",
            ].join(" ");
            const normWindow = normalizeSearchText(windowStr);
            if (start4Grams.some((g4) => normWindow.includes(g4)) || startPhrases.some((sp) => normWindow.includes(sp))) {
                contentStartIdx = i;
                break;
            }
        }

        if (contentStartIdx !== -1) {
            firstMatchedIdx = contentStartIdx;
            let foundBulletIdx = -1;
            let foundTitleIdx = -1;

            for (let back = 1; back <= 8; back++) {
                const prevIdx = contentStartIdx - back;
                if (prevIdx < 0) break;
                const prevItem = startPageData.items[prevIdx];
                if (isIgnoredPageFooterOrArtifact(prevItem, startPageData.originalHeight)) continue;
                const prevStr = prevItem.str.trim();
                const prevNorm = normalizeSearchText(prevStr);
                if (!prevStr) continue;

                if (/^[-−•*#]/.test(prevStr)) {
                    foundBulletIdx = prevIdx;
                    break;
                }
                if (/^\d+(\.\d+)*\./.test(prevStr) || /^(?:UNIDADE|UNIDAD|TEMA|UD)\b/i.test(prevStr)) {
                    foundTitleIdx = prevIdx;
                    if (prevIdx > 0) {
                        const aboveStr = startPageData.items[prevIdx - 1]?.str?.trim() || "";
                        if (/^(?:UNIDADE|UNIDAD)\b/i.test(aboveStr)) foundTitleIdx = prevIdx - 1;
                    }
                    break;
                }
                if (normTitleWords.length > 0 && normTitleWords.some((tw) => prevNorm.includes(tw))) {
                    if (foundTitleIdx === -1) foundTitleIdx = prevIdx;
                }
                if (back > 3 && prevStr.endsWith(".") && !normTitleWords.some((tw) => prevNorm.includes(tw))) {
                    break;
                }
            }

            if (foundBulletIdx !== -1) firstMatchedIdx = foundBulletIdx;
            else if (foundTitleIdx !== -1) firstMatchedIdx = foundTitleIdx;
        }

        if (firstMatchedIdx === -1) {
            for (let i = 0; i < startPageData.items.length; i++) {
                const item = startPageData.items[i];
                if (isIgnoredPageFooterOrArtifact(item, startPageData.originalHeight)) continue;
                const normItem = normalizeSearchText(item.str);
                if (normItem.length >= 5 && normTitle.length >= 5 && (normTitle === normItem || normItem.includes(normTitle))) {
                    firstMatchedIdx = i;
                    break;
                }
            }
        }
    }

    if (firstMatchedIdx === -1) firstMatchedIdx = 0;

    let endPageNumber = startPageNumber;
    let endMatchedIdx = -1;

    for (let i = startPageData.items.length - 1; i >= firstMatchedIdx; i--) {
        const item = startPageData.items[i];
        if (isIgnoredPageFooterOrArtifact(item, startPageData.originalHeight)) continue;
        const windowStr = [
            startPageData.items[Math.max(0, i - 2)]?.str || "",
            startPageData.items[Math.max(0, i - 1)]?.str || "",
            item.str || "",
        ].join(" ");
        const normWindow = normalizeSearchText(windowStr);
        if (endPhrases.some((ep) => normWindow.includes(ep))) {
            endMatchedIdx = i;
            break;
        }
    }

    if (endMatchedIdx !== -1) {
        endPageNumber = startPageNumber;
    } else {
        const nextPageData = pageDataList.find((p) => p.pageNumber === startPageNumber + 1);
        if (nextPageData && nextPageData.items.length > 0) {
            for (let i = 0; i < nextPageData.items.length; i++) {
                const item = nextPageData.items[i];
                if (isIgnoredPageFooterOrArtifact(item, nextPageData.originalHeight)) continue;
                const windowStr = [
                    nextPageData.items[Math.max(0, i - 2)]?.str || "",
                    nextPageData.items[Math.max(0, i - 1)]?.str || "",
                    item.str || "",
                ].join(" ");
                const normWindow = normalizeSearchText(windowStr);
                if (endPhrases.some((ep) => normWindow.includes(ep))) {
                    endMatchedIdx = i;
                    endPageNumber = startPageNumber + 1;
                    break;
                }
            }
        }

        if (endMatchedIdx === -1) {
            endPageNumber = startPageNumber;
            for (let i = startPageData.items.length - 1; i >= firstMatchedIdx; i--) {
                if (!isIgnoredPageFooterOrArtifact(startPageData.items[i], startPageData.originalHeight)) {
                    endMatchedIdx = i;
                    break;
                }
            }
            if (endMatchedIdx === -1) endMatchedIdx = startPageData.items.length - 1;
        }
    }

    const finalEndPage = pageDataList.find((p) => p.pageNumber === endPageNumber) || startPageData;
    const endStr = finalEndPage.items[endMatchedIdx]?.str?.trim() || "";
    if (/^[-−•*]/.test(endStr) && endMatchedIdx > (endPageNumber === startPageNumber ? firstMatchedIdx : 0)) {
        endMatchedIdx--;
    }

    const startPageItems = startPageData.items
        .slice(firstMatchedIdx, endPageNumber === startPageNumber ? endMatchedIdx + 1 : undefined)
        .filter((i) => !isIgnoredPageFooterOrArtifact(i, startPageData.originalHeight));

    const endPageData = pageDataList.find((p) => p.pageNumber === endPageNumber) || startPageData;
    const nextPageItems =
        endPageNumber > startPageNumber
            ? endPageData.items
                  .slice(0, endMatchedIdx + 1)
                  .filter((i) => !isIgnoredPageFooterOrArtifact(i, endPageData.originalHeight))
            : [];

    const allMatchedItems = [...startPageItems, ...nextPageItems];
    const startUnscaledY =
        startPageItems.length > 0
            ? Math.min(...startPageItems.map((i) => i.y))
            : startPageData.items[firstMatchedIdx]?.y || 40;

    const targetEndItems =
        endPageNumber === startPageNumber ? startPageItems : nextPageItems.length > 0 ? nextPageItems : startPageItems;
    const endUnscaledBottom =
        targetEndItems.length > 0
            ? Math.max(...targetEndItems.map((i) => i.y + i.height))
            : (endPageData.items[endMatchedIdx]?.y || 0) + (endPageData.items[endMatchedIdx]?.height || 20);

    const minX = allMatchedItems.length > 0 ? Math.min(...allMatchedItems.map((i) => i.x)) : 40;
    const maxX =
        allMatchedItems.length > 0
            ? Math.max(...allMatchedItems.map((i) => i.x + i.width))
            : startPageData.originalWidth - 40;

    return {
        startPage: startPageNumber,
        endPage: endPageNumber,
        startUnscaledY,
        endUnscaledBottom,
        minX,
        maxX,
        pageWidth: startPageData.originalWidth,
    };
}
