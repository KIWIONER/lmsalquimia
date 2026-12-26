'use client';

import React, { useEffect, useRef, useState, useCallback } from "react";
import { Loader2, AlertCircle } from "lucide-react";
import type { GlobalHighlight } from "./pdfTextUtils";
import { PdfToolbar } from "./PdfToolbar";
import { PdfPageItem } from "./PdfPageItem";
import { usePdfDocument, resolvePdfViewerUrl } from "./usePdfDocument";
import { computeRawHighlight, recalculateHighlightPositions } from "./pdfHighlight";

export type { GlobalHighlight };
export { resolvePdfViewerUrl };

interface PdfCanvasViewerProps {
    pdfUrl: string;
    cardTitle?: string;
    cardContent?: string;
    cardIndex?: number;
    enableHighlight?: boolean;
    onToggleHighlight?: (enabled: boolean) => void;
    onTextFound?: (pageNumber: number) => void;
    className?: string;
}

export const PdfCanvasViewer: React.FC<PdfCanvasViewerProps> = ({
    pdfUrl,
    cardTitle,
    cardContent,
    cardIndex,
    enableHighlight = false,
    onToggleHighlight,
    onTextFound,
    className = "",
}) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const pagesContainerRef = useRef<HTMLDivElement | null>(null);
    const [scale, setScale] = useState<number>(1.25);
    const [manualSearch, setManualSearch] = useState<string>("");
    const [showSearchInput, setShowSearchInput] = useState<boolean>(false);
    const [globalHighlight, setGlobalHighlight] = useState<GlobalHighlight | null>(null);

    const { resolvedPdfUrl, pdfDoc, numPages, loading, error, pageDataList } = usePdfDocument(pdfUrl);

    useEffect(() => {
        setGlobalHighlight(null);
    }, [pdfUrl]);

    const updateHighlight = useCallback(() => {
        if (!enableHighlight || !pageDataList.length || (!cardTitle && !cardContent && !manualSearch)) {
            setGlobalHighlight(null);
            return;
        }

        const raw = computeRawHighlight({
            pageDataList,
            cardTitle,
            cardContent,
            cardIndex,
            manualSearch,
        });
        if (!raw) return;

        const calculated = recalculateHighlightPositions(raw, scale);
        if (!calculated) return;

        setGlobalHighlight(calculated);
        if (onTextFound) onTextFound(raw.startPage);

        setTimeout(() => {
            const container = containerRef.current;
            if (container) {
                const containerHeight = container.clientHeight || 600;
                const targetScrollTop = calculated.top - containerHeight / 3;
                container.scrollTo({
                    top: Math.max(0, targetScrollTop),
                    behavior: "smooth",
                });
            }
        }, 80);
    }, [enableHighlight, pageDataList, cardTitle, cardContent, cardIndex, manualSearch, scale, onTextFound]);

    useEffect(() => {
        const timer = setTimeout(() => {
            updateHighlight();
        }, 120);
        return () => clearTimeout(timer);
    }, [updateHighlight]);

    useEffect(() => {
        if (!globalHighlight) return;
        const updated = recalculateHighlightPositions(globalHighlight, scale);
        if (updated) setGlobalHighlight(updated);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scale]);

    const handleCenterOnHighlight = () => {
        if (globalHighlight && containerRef.current) {
            const containerHeight = containerRef.current.clientHeight || 600;
            const targetScrollTop = globalHighlight.top - containerHeight / 3;
            containerRef.current.scrollTo({
                top: Math.max(0, targetScrollTop),
                behavior: "smooth",
            });
        }
    };

    const handleZoomIn = () => setScale((s) => Math.min(s + 0.2, 2.5));
    const handleZoomOut = () => setScale((s) => Math.max(s - 0.2, 0.6));
    const handleFitWidth = () => {
        if (containerRef.current && pageDataList[0]) {
            const availableWidth = containerRef.current.clientWidth - 48;
            const newScale = availableWidth / pageDataList[0].originalWidth;
            setScale(Math.max(0.6, Math.min(newScale, 2.0)));
        }
    };

    return (
        <div className={`flex flex-col h-full w-full bg-slate-900 text-slate-100 overflow-hidden relative select-none ${className}`}>
            <PdfToolbar
                enableHighlight={enableHighlight}
                onToggleHighlight={onToggleHighlight}
                globalHighlight={globalHighlight}
                onCenterOnHighlight={handleCenterOnHighlight}
                showSearchInput={showSearchInput}
                setShowSearchInput={setShowSearchInput}
                manualSearch={manualSearch}
                setManualSearch={setManualSearch}
                scale={scale}
                onZoomIn={handleZoomIn}
                onZoomOut={handleZoomOut}
                onFitWidth={handleFitWidth}
            />

            <div
                ref={containerRef}
                className="flex-1 w-full h-full overflow-y-auto overflow-x-auto p-4 flex flex-col items-center gap-6 bg-slate-900 custom-scrollbar relative"
            >
                {loading && (
                    <div className="absolute inset-0 z-40 bg-slate-900/90 flex flex-col items-center justify-center gap-3 backdrop-blur-xs">
                        <Loader2 size={32} className="text-emerald-400 animate-spin" />
                        <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">
                            Cargando documento PDF de alta fidelidad...
                        </span>
                    </div>
                )}

                {error && (
                    <div className="m-auto p-6 max-w-md bg-rose-950/40 border border-rose-800 rounded-2xl flex flex-col items-center text-center gap-3">
                        <AlertCircle size={32} className="text-rose-400" />
                        <h4 className="text-sm font-bold text-rose-200">Error al visualizar PDF</h4>
                        <p className="text-xs text-rose-300/80">{error}</p>
                        <a
                            href={resolvedPdfUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold transition-all shadow-md"
                        >
                            Abrir PDF en pestaña nueva
                        </a>
                    </div>
                )}

                {!loading && !error && (
                    <div ref={pagesContainerRef} className="flex flex-col items-center gap-6 pb-20 relative">
                        {Array.from({ length: numPages }, (_, idx) => {
                            const pageNum = idx + 1;
                            return (
                                <PdfPageItem
                                    key={pageNum}
                                    pageNum={pageNum}
                                    pdfDoc={pdfDoc}
                                    scale={scale}
                                    pageData={pageDataList[idx]}
                                />
                            );
                        })}

                        {globalHighlight && (
                            <div
                                className="absolute pointer-events-none transition-all duration-300 z-30"
                                style={{
                                    left: `${globalHighlight.left}px`,
                                    top: `${globalHighlight.top}px`,
                                    width: `${globalHighlight.width}px`,
                                    height: `${globalHighlight.height}px`,
                                    border: "3px solid #10b981",
                                    backgroundColor: "rgba(16, 185, 129, 0.12)",
                                    borderRadius: "8px",
                                    boxShadow: "0 0 0 2px rgba(16, 185, 129, 0.35), 0 8px 32px rgba(16, 185, 129, 0.25)",
                                }}
                            />
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};
