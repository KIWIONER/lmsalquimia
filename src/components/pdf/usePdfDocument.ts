'use client';

import { useEffect, useState } from "react";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { getErrorMessage } from "@/lib/shared/errors";
import type { PageData, PageTextItem } from "./pdfTextUtils";

if (typeof window !== "undefined" && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
}

interface RawTextItem {
    str?: unknown;
    transform?: number[];
    width?: number;
    height?: number;
}

export function resolvePdfViewerUrl(rawUrl: string): string {
    if (!rawUrl) return "";
    if (rawUrl.startsWith("s3://")) {
        const withoutScheme = rawUrl.slice(5);
        const slashIdx = withoutScheme.indexOf("/");
        if (slashIdx === -1) return rawUrl;
        const key = withoutScheme.slice(slashIdx + 1);
        return `/api/storage/view?key=${encodeURIComponent(key)}`;
    }
    return rawUrl;
}

export function usePdfDocument(pdfUrl: string) {
    const resolvedPdfUrl = resolvePdfViewerUrl(pdfUrl);
    const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
    const [numPages, setNumPages] = useState<number>(0);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [pageDataList, setPageDataList] = useState<PageData[]>([]);

    useEffect(() => {
        let isMounted = true;
        setLoading(true);
        setError(null);
        setPageDataList([]);

        async function loadPdf() {
            try {
                const loadingTask = pdfjsLib.getDocument({
                    url: resolvedPdfUrl,
                    cMapUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/cmaps/",
                    cMapPacked: true,
                    standardFontDataUrl: "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/standard_fonts/",
                });

                const doc = await loadingTask.promise;
                if (!isMounted) return;

                setPdfDoc(doc);
                setNumPages(doc.numPages);

                const pagesData: PageData[] = [];
                for (let p = 1; p <= doc.numPages; p++) {
                    const page = await doc.getPage(p);
                    const viewport = page.getViewport({ scale: 1.0 });
                    const textContent = await page.getTextContent();

                    const items: PageTextItem[] = [];
                    let fullText = "";

                    for (const raw of textContent.items) {
                        const item = raw as RawTextItem;
                        if (typeof item.str !== "string" || !item.str) continue;
                        const transform = item.transform ?? [1, 0, 0, 1, 0, 0];
                        const tx = transform[4] || 0;
                        const ty = transform[5] || 0;
                        const itemW = item.width || 0;
                        const itemH = item.height || Math.abs(transform[0]) || 12;
                        const pageH = viewport.height;

                        const x = tx;
                        const y = Math.max(0, pageH - ty - itemH);

                        const startChar = fullText.length;
                        fullText += (fullText.length > 0 ? " " : "") + item.str;
                        const endChar = fullText.length;

                        items.push({
                            str: item.str,
                            x,
                            y,
                            width: itemW,
                            height: itemH,
                            startChar,
                            endChar,
                        });
                    }

                    pagesData.push({
                        pageNumber: p,
                        items,
                        fullText,
                        originalWidth: viewport.width,
                        originalHeight: viewport.height,
                    });
                }

                if (isMounted) {
                    setPageDataList(pagesData);
                    setLoading(false);
                }
            } catch (err: unknown) {
                if (isMounted) {
                    setError(getErrorMessage(err) || "Error al abrir el documento");
                    setLoading(false);
                }
            }
        }

        if (pdfUrl) {
            void loadPdf();
        }

        return () => {
            isMounted = false;
        };
    }, [pdfUrl, resolvedPdfUrl]);

    return {
        resolvedPdfUrl,
        pdfDoc,
        numPages,
        loading,
        error,
        pageDataList,
    };
}
